"use client";

import {
  ChangeEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import "./model-grid.css";
import "./product-blend.css";
import "./studio-enhancements.css";
import {
  markDraftImagesCleared,
  readDraftImages,
  saveDraftImages,
  studioDraftClearKey,
  studioDraftFormKey,
} from "../lib/studio-draft";
import { matchesStudioHistory, retainStudioHistory } from "../lib/studio-history";
import type { StudioRecipe } from "../lib/studio-recipes";
import GeneratedResult, { type HandoffTargetMode } from "./components/GeneratedResult";
import ImageComparisonDialog from "./components/ImageComparisonDialog";
import StudioRecipesBar from "./components/StudioRecipesBar";
import StorageCleanupSection from "./components/StorageCleanupSection";
import TextEditWorkspace from "./components/TextEditWorkspace";
import ProductBlendWorkspace from "./components/ProductBlendWorkspace";
import { recognizeImageText, terminateOcr } from "../lib/browser-ocr";
import { createTextEditGuideImage } from "../lib/text-edit-guide";
import {
  generationCountForMode,
  generationTiming,
  partialGenerationMessage,
  missingImageCount,
  normalizeStudioMode,
  supportsMultipleImages,
  type StudioMode,
} from "../lib/job-lifecycle";
import {
  waitForJobStatus,
  type JobStatusSnapshot,
} from "../lib/job-status-poller";
import {
  lightweightSavedJob,
  restorePendingJob,
} from "../lib/job-recovery";
import {
  imageIntakeTarget,
  installPagePasteListener,
} from "../lib/image-intake";
import {
  buildTextEditPrompt,
  hasPendingReplacement,
  persistentTextEditReferences,
  preferredTextEditSource,
  shouldCollapseTextEditWorkspace,
  shouldDismissTextEditWorkspace,
  type NormalizedBox,
  type TextRegion,
} from "../lib/text-edit";
import { createProductBlendMaskImage } from "../lib/product-blend-guide";
import {
  isValidProductBox,
  prepareProductBlendInput,
  shouldCollapseProductBlendWorkspace,
  type ProductBlendState,
} from "../lib/product-blend";
import {
  apiProvider,
  apiProviderModels,
  createLatestProviderRequestGate,
  type ApiSource,
  type StudioModel,
} from "../lib/api-providers";
import { downloadImageBatch } from "../lib/batch-download";
import { fitGptImage2Size, usesGptImage2SizeLimits } from "../lib/gpt-image-size";
import {
  imageUpscaleModelOptions,
  preferredImageUpscaleModel,
  prepareImageUpscaleInput,
} from "../lib/image-upscale";
import {
  availableResolutions,
  modelSuffixResolution,
  outputResolutionForSelection,
} from "../lib/adaptive-resolution";

type Attachment = { name: string; data: string; transient?: boolean; role?: "mask" };
type StudioDraftForm = {
  prompt: string;
  apiSource: ApiSource;
  model: string;
  ratioName: string;
  resolution: string;
  quality: string;
  count: number;
  mode: StudioMode;
  productBlendPrompt: string;
};
type StudioDraftImages = {
  attachments: Attachment[];
  textEditImage: Attachment | null;
  textRegions: TextRegion[];
  productBlendImage: Attachment | null;
  productBlendBox: NormalizedBox | null;
};

type TextEditState = { sourceImage: Attachment; regions: TextRegion[] };
type Turn = {
  id: string;
  prompt: string;
  images: string[];
  createdAt: number;
  generationDurationMs?: number;
  queueWaitMs?: number;
  modelId?: string;
  modelName?: string;
  ratioName?: string;
  size?: string;
  resolution?: string;
  count?: number;
  requestedCount?: number;
  supplementedJobs?: string[];
  favorite?: boolean;
  diagnostics?: string[];
  quality?: string;
  attachments?: Attachment[];
  apiSource?: ApiSource;
  status?: "completed" | "failed" | "cancelled" | "unconfirmed";
  error?: string;
  mode?: StudioMode;
  textEdit?: TextEditState;
  productBlend?: ProductBlendState;
};
type GenerationJob = Omit<
  Turn,
  "id" | "images" | "createdAt" | "generationDurationMs" | "queueWaitMs"
> & {
  queueId: string;
  apiKey: string;
  quality: string;
  submittedAt?: number;
  serverStartedAt?: number;
  referencesOmitted?: boolean;
  receivedImages?: string[];
  supplementFor?: string;
};
type SavedGenerationJob = Omit<GenerationJob, "apiKey">;
type ActiveGeneration = {
  job: GenerationJob;
  images: string[];
  hidden: boolean;
  issue?: string;
};

const preferredModelStorageKey = (source: ApiSource) =>
  `dialogue-studio-default-model-${source}`;
const initialDefaultModels: Record<ApiSource, string> = {
  cherryin: "openai/gpt-image-2",
  bfl: "bfl/flux-2-pro-preview",
  apilio: "gpt-image-2",
  goapi: "gpt-image-2",
};
function savedPreferredModel(source: ApiSource) {
  return typeof window === "undefined"
    ? ""
    : localStorage.getItem(preferredModelStorageKey(source)) || "";
}
function preferredModelFor(source: ApiSource, models: typeof fallbackModels) {
  const preferred = savedPreferredModel(source);
  if (models.some((item) => item.id === preferred)) return preferred;
  const initial = initialDefaultModels[source];
  return models.some((item) => item.id === initial)
    ? initial
    : models[0]?.id || "";
}

const fallbackModels: StudioModel[] = [
  {
    id: "openai/gpt-image-2",
    name: "GPT Image 2",
    note: "4K 与图片编辑首选",
    mark: "✦",
  },
  {
    id: "openai/gpt-image-1",
    name: "GPT Image 1",
    note: "稳定、通用的图像生成",
    mark: "◇",
  },
  {
    id: "google/gemini-3-pro-image-preview",
    name: "Gemini 3 Pro",
    note: "原生支持 4K",
    mark: "✧",
  },
  {
    id: "google/gemini-3.1-flash-image-preview",
    name: "Gemini 3.1 Flash",
    note: "快速生成，原生支持 4K",
    mark: "⚡",
  },
  {
    id: "qwen/qwen-image(free)",
    name: "Qwen Image",
    note: "免费图片生成通道",
    mark: "Q",
  },
];
const bflModels = [
  {
    id: "bfl/flux-3-image",
    name: "FLUX 3 Image",
    note: "Black Forest Labs · 最新生成与编辑",
    mark: "3",
  },
  {
    id: "bfl/flux-2-pro-preview",
    name: "FLUX.2 Pro Preview",
    note: "Black Forest Labs · 最新 Pro 预览",
    mark: "F",
  },
  { id: "bfl/flux-2-pro", name: "FLUX.2 Pro", note: "Black Forest Labs · 稳定版本", mark: "P" },
  {
    id: "bfl/flux-2-max",
    name: "FLUX.2 Max",
    note: "Black Forest Labs · 最高质量",
    mark: "M",
  },
  { id: "bfl/flux-2-flex", name: "FLUX.2 Flex", note: "Black Forest Labs · 文字与细节", mark: "F" },
  { id: "bfl/flux-2-klein-9b-preview", name: "FLUX.2 Klein 9B Preview", note: "Black Forest Labs · 快速预览", mark: "K" },
  { id: "bfl/flux-2-klein-9b", name: "FLUX.2 Klein 9B", note: "Black Forest Labs · 快速稳定", mark: "K" },
  {
    id: "bfl/flux-2-klein-4b",
    name: "FLUX.2 Klein 4B",
    note: "Black Forest Labs · 快速省 Credits",
    mark: "K",
  },
  {
    id: "bfl/flux-kontext-pro",
    name: "FLUX Kontext Pro",
    note: "Black Forest Labs · 参考图编辑",
    mark: "E",
  },
];

function isBflModel(modelId?: string) {
  return Boolean(modelId?.startsWith("bfl/"));
}
function isGptImage2(modelId?: string) {
  return Boolean(modelId && /(?:^|\/)gpt-image-2(?:-|$)/i.test(modelId));
}
function sourceForModel(modelId?: string): ApiSource {
  return isBflModel(modelId) ? "bfl" : "cherryin";
}
function modelLogo(modelId: string, modelName: string) {
  const value = `${modelId} ${modelName}`.toLowerCase();
  if (/seedream|seededit/.test(value)) return "/model-logos/jimeng.svg";
  if (/grok|xai|x\.ai/.test(value)) return "/model-logos/grok.svg";
  if (/gemini|google\//.test(value)) return "/model-logos/gemini.svg";
  if (/gpt|openai|dall[ -]?e/.test(value)) return "/model-logos/openai.svg";
  if (/qwen|通义/.test(value)) return "/model-logos/qwen.svg";
  if (/kolors|可图|快手/.test(value)) return "/model-logos/kolors.svg";
  if (/flux|black forest|bfl\//.test(value)) return "/model-logos/flux.svg";
  return "";
}
type ModelVendor = { key: string; name: string; logo: string; mark: string };
function modelVendor(modelId: string, modelName: string): ModelVendor {
  const value = `${modelId} ${modelName}`.toLowerCase();
  if (/seedream|seededit|doubao|豆包|即梦/.test(value))
    return {
      key: "jimeng",
      name: "即梦 / 字节跳动",
      logo: "/model-logos/jimeng.svg",
      mark: "即",
    };
  if (/gpt|openai|dall[ -]?e/.test(value))
    return {
      key: "openai",
      name: "OpenAI",
      logo: "/model-logos/openai.svg",
      mark: "O",
    };
  if (/flux|black forest|bfl\//.test(value))
    return {
      key: "bfl",
      name: "Black Forest Labs",
      logo: "/model-logos/flux.svg",
      mark: "F",
    };
  if (/gemini|imagen|google\//.test(value))
    return {
      key: "google",
      name: "Google",
      logo: "/model-logos/gemini.svg",
      mark: "G",
    };
  if (/grok|xai|x\.ai/.test(value))
    return {
      key: "xai",
      name: "xAI",
      logo: "/model-logos/grok.svg",
      mark: "X",
    };
  if (/qwen|通义|alibaba|aliyun/.test(value))
    return {
      key: "qwen",
      name: "阿里巴巴 / 通义",
      logo: "/model-logos/qwen.svg",
      mark: "Q",
    };
  if (/kolors|可图|kling|快手/.test(value))
    return {
      key: "kuaishou",
      name: "快手",
      logo: "/model-logos/kolors.svg",
      mark: "K",
    };
  if (/hunyuan|混元|tencent/.test(value))
    return { key: "tencent", name: "腾讯", logo: "", mark: "腾" };
  if (/midjourney/.test(value))
    return { key: "midjourney", name: "Midjourney", logo: "", mark: "M" };
  if (/stable diffusion|stability|sdxl|sd3(?:\.|-|_)/.test(value))
    return { key: "stability", name: "Stability AI", logo: "", mark: "S" };
  if (/recraft/.test(value))
    return { key: "recraft", name: "Recraft", logo: "", mark: "R" };
  if (/ideogram/.test(value))
    return { key: "ideogram", name: "Ideogram", logo: "", mark: "I" };
  if (/minimax|海螺/.test(value))
    return { key: "minimax", name: "MiniMax", logo: "", mark: "M" };
  return { key: "other", name: "其他模型", logo: "", mark: "◇" };
}
const ratios = [
  { name: "智能", value: "1024x1024", shape: "smart", ratio: [1, 1] },
  { name: "21:9", value: "1024x448", shape: "wide", ratio: [21, 9] },
  { name: "16:9", value: "1024x576", shape: "wide", ratio: [16, 9] },
  { name: "3:2", value: "1024x688", shape: "landscape", ratio: [3, 2] },
  { name: "4:3", value: "1024x768", shape: "landscape", ratio: [4, 3] },
  { name: "1:1", value: "1024x1024", shape: "square", ratio: [1, 1] },
  { name: "3:4", value: "768x1024", shape: "portrait", ratio: [3, 4] },
  { name: "2:3", value: "688x1024", shape: "portrait", ratio: [2, 3] },
  { name: "9:16", value: "576x1024", shape: "portrait", ratio: [9, 16] },
];

function outputSize(
  widthRatio: number,
  heightRatio: number,
  resolution: string,
  modelId?: string,
) {
  // GPT Image 2 caps each edge at 3840px and the whole image at 8,294,400px.
  // Fit the nominal 4K selection inside both limits while keeping the ratio.
  if (usesGptImage2SizeLimits(modelId) && resolution === "4K") {
    return fitGptImage2Size(widthRatio / heightRatio);
  }
  const edge = resolution === "4K" ? 4096 : resolution === "2K" ? 2048 : 1024;
  const align = (value: number) => Math.max(16, Math.round(value / 16) * 16);
  if (widthRatio >= heightRatio)
    return `${edge}x${align((edge * heightRatio) / widthRatio)}`;
  return `${align((edge * widthRatio) / heightRatio)}x${edge}`;
}

function fixedOutputSize(
  ratioName: string,
  resolution: string,
  modelId?: string,
) {
  const selected = ratios.find((item) => item.name === ratioName) || ratios[0];
  return outputSize(selected.ratio[0], selected.ratio[1], resolution, modelId);
}

async function intelligentOutputSize(
  attachments: Attachment[],
  resolution: string,
  modelId?: string,
) {
  if (!attachments.length) return outputSize(1, 1, resolution, modelId);
  const dimensions = await imageDimensions(attachments[0].data);
  if (!dimensions) return undefined;
  return outputSize(dimensions.width, dimensions.height, resolution, modelId);
}

function imageDimensions(source: string) {
  return new Promise<{ width: number; height: number } | null>((resolve) => {
    const image = new Image();
    image.onload = () =>
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => resolve(null);
    image.src = source;
  });
}

const recentTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

type ComparisonImage = { turnId: string; index: number };

export default function Home() {
  const [studioMode, setStudioMode] = useState<StudioMode>("generate");
  const [apiKey, setApiKey] = useState("");
  const [bflApiKey, setBflApiKey] = useState("");
  const [apilioApiKey, setApilioApiKey] = useState("");
  const [goapiApiKey, setGoapiApiKey] = useState("");
  const [apiSource, setApiSource] = useState<ApiSource>("cherryin");
  const [settingsSource, setSettingsSource] = useState<ApiSource>("cherryin");
  const [cherryModels, setCherryModels] = useState(fallbackModels);
  const [apilioModels, setApilioModels] = useState<typeof fallbackModels>([]);
  const [goapiModels, setGoapiModels] = useState<typeof fallbackModels>(
    apiProviderModels("goapi"),
  );
  const [prompt, setPrompt] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [textEditImage, setTextEditImage] = useState<Attachment | null>(null);
  const [textRegions, setTextRegions] = useState<TextRegion[]>([]);
  const [activeTextRegion, setActiveTextRegion] = useState<string | null>(null);
  const [recognizingText, setRecognizingText] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [textEditWorkspaceExpanded, setTextEditWorkspaceExpanded] = useState(true);
  const [productBlendImage, setProductBlendImage] = useState<Attachment | null>(null);
  const [productBlendBox, setProductBlendBox] = useState<NormalizedBox | null>(null);
  const [productBlendPrompt, setProductBlendPrompt] = useState("");
  const [productBlendWorkspaceExpanded, setProductBlendWorkspaceExpanded] = useState(true);
  const [modelOptions, setModelOptions] = useState(fallbackModels);
  const [model, setModel] = useState(fallbackModels[0].id);
  const [expandedModelVendors, setExpandedModelVendors] = useState<
    Record<ApiSource, string[]>
  >({ cherryin: [], bfl: [], apilio: [], goapi: [] });
  const [size, setSize] = useState(ratios[0].value);
  const [ratioName, setRatioName] = useState("智能");
  const [quality, setQuality] = useState("medium");
  const [resolution, setResolution] = useState("2K");
  const modelResolution = isBflModel(model) ? undefined : modelSuffixResolution(model);
  const selectedResolution = modelResolution || resolution;
  const [count, setCount] = useState(1);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [historyQuery, setHistoryQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const turnsRef = useRef<Turn[]>([]);
  const [activeGenerations, setActiveGenerations] = useState<ActiveGeneration[]>([]);
  const busy = activeGenerations.length > 0;
  const [error, setError] = useState("");
  const [diagnosticCopied, setDiagnosticCopied] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [panel, setPanel] = useState<
    "model" | "format" | "mentions" | "settings" | null
  >(null);
  const [actionMenu, setActionMenu] = useState<string | null>(null);
  const [recentMenu, setRecentMenu] = useState<{ id: string; top: number; right: number } | null>(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [preview, setPreview] = useState<{
    turnId: string;
    index: number;
  } | null>(null);
  const [comparison, setComparison] = useState<ComparisonImage[]>([]);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [recipes, setRecipes] = useState<StudioRecipe[]>([]);
  const [notifyOnComplete, setNotifyOnComplete] = useState(true);
  const [referencePreview, setReferencePreview] = useState<{
    references: Attachment[];
    index: number;
  } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const conversationEnd = useRef<HTMLDivElement>(null);
  const initialBottomPositioned = useRef(false);
  const restoredScrollTop = useRef<number | null>(null);
  const pageUnloadingRef = useRef(false);
  const activeJobsRef = useRef(new Map<string, GenerationJob>());
  const checkingJobsRef = useRef(new Set<string>());
  const modelRequestGateRef = useRef(createLatestProviderRequestGate());
  const ocrRequestRef = useRef(0);

  useEffect(() => {
    if (
      studioMode !== "text-edit" ||
      !textEditWorkspaceExpanded ||
      !textEditImage
    ) return;

    const dismissOutside = (event: PointerEvent) => {
      const pointerInside = Boolean(
        composerRef.current?.contains(event.target as Node),
      );
      if (
        shouldDismissTextEditWorkspace(
          textEditWorkspaceExpanded,
          Boolean(textEditImage),
          pointerInside,
        )
      ) {
        setTextEditWorkspaceExpanded(false);
      }
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTextEditWorkspaceExpanded(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissWithEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissWithEscape);
    };
  }, [studioMode, textEditWorkspaceExpanded, textEditImage]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("dialogue-studio-scroll");
      if (saved !== null && Number.isFinite(Number(saved)))
        restoredScrollTop.current = Number(saved);
    } catch {}
    const persistScroll = () => {
      pageUnloadingRef.current = true;
      try {
        sessionStorage.setItem(
          "dialogue-studio-scroll",
          String(window.scrollY),
        );
      } catch {}
    };
    const resumePage = () => {
      pageUnloadingRef.current = false;
    };
    window.addEventListener("beforeunload", persistScroll);
    window.addEventListener("pagehide", persistScroll);
    window.addEventListener("pageshow", resumePage);
    return () => {
      window.removeEventListener("beforeunload", persistScroll);
      window.removeEventListener("pagehide", persistScroll);
      window.removeEventListener("pageshow", resumePage);
    };
  }, []);

  useEffect(() => () => { void terminateOcr(); }, []);

  useEffect(() => {
    const restoredKey = localStorage.getItem("dialogue-studio-api-key") || "";
    const restoredBflKey =
      localStorage.getItem("dialogue-studio-bfl-api-key") || "";
    const restoredApilioKey =
      localStorage.getItem("dialogue-studio-apilio-api-key") || "";
    const restoredGoapiKey =
      localStorage.getItem(apiProvider("goapi").keyStorageKey) || "";
    let restoredApilioModels: typeof fallbackModels = [];
    let restoredGoapiModels = apiProviderModels("goapi");
    try {
      const cached = JSON.parse(
        localStorage.getItem("dialogue-studio-apilio-models") || "[]",
      ) as typeof fallbackModels;
      if (Array.isArray(cached))
        restoredApilioModels = cached.filter((item) => item?.id && item?.name);
    } catch {}
    try {
      const cached = JSON.parse(
        localStorage.getItem(apiProvider("goapi").modelsStorageKey) || "[]",
      ) as typeof fallbackModels;
      if (Array.isArray(cached) && cached.length)
        restoredGoapiModels = cached.filter((item) => item?.id && item?.name);
    } catch {}
    const savedSource = localStorage.getItem("dialogue-studio-api-source");
    const restoredSource: ApiSource =
      savedSource === "bfl" || savedSource === "apilio" || savedSource === "goapi"
        ? savedSource
        : "cherryin";
    setApiKey(restoredKey);
    setBflApiKey(restoredBflKey);
    setApilioApiKey(restoredApilioKey);
    setGoapiApiKey(restoredGoapiKey);
    setApilioModels(restoredApilioModels);
    setGoapiModels(restoredGoapiModels);
    setApiSource(restoredSource);
    setSettingsSource(restoredSource);
    try {
      const savedVendors = JSON.parse(
        localStorage.getItem("dialogue-studio-expanded-model-vendors") ||
          "null",
      ) as Partial<Record<ApiSource, string[]>> | null;
      if (savedVendors)
        setExpandedModelVendors({
          cherryin: savedVendors.cherryin || [],
          bfl: savedVendors.bfl || [],
          apilio: savedVendors.apilio || [],
          goapi: savedVendors.goapi || [],
        });
    } catch {}
    if (restoredSource === "bfl") {
      setModelOptions(bflModels);
      setModel(preferredModelFor("bfl", bflModels));
    } else if (restoredSource === "apilio") {
      setModelOptions(restoredApilioModels);
      setModel(preferredModelFor("apilio", restoredApilioModels));
    } else if (restoredSource === "goapi") {
      setModelOptions(restoredGoapiModels);
      setModel(preferredModelFor("goapi", restoredGoapiModels));
    } else {
      setModel(preferredModelFor("cherryin", fallbackModels));
    }
    try {
      const draft = JSON.parse(localStorage.getItem(studioDraftFormKey) || "null") as Partial<StudioDraftForm> | null;
      if (draft) {
        if (typeof draft.prompt === "string") setPrompt(draft.prompt);
        if (draft.apiSource === restoredSource && typeof draft.model === "string" && draft.model)
          setModel(draft.model);
        const ratio = ratios.find((item) => item.name === draft.ratioName);
        if (ratio) {
          setRatioName(ratio.name);
          setSize(ratio.value);
        }
        if (["1K", "2K", "4K", "自适应"].includes(draft.resolution || "") &&
            (draft.resolution !== "自适应" || restoredSource === "apilio") &&
            (draft.resolution !== "4K" || restoredSource !== "bfl"))
          setResolution(draft.resolution!);
        if (["low", "medium", "high"].includes(draft.quality || "")) setQuality(draft.quality!);
        if (typeof draft.count === "number" && Number.isInteger(draft.count) && draft.count >= 1 && draft.count <= 4)
          setCount(draft.count);
        setStudioMode(normalizeStudioMode(draft.mode));
        if (typeof draft.productBlendPrompt === "string") setProductBlendPrompt(draft.productBlendPrompt);
      }
    } catch {}
    void readDraftImages<StudioDraftImages>().then((draft) => {
      const clear = localStorage.getItem(studioDraftClearKey);
      if (!draft || clear?.startsWith("all:")) return;
      setAttachments(clear?.startsWith("attachments:") ? [] : draft.attachments || []);
      setTextEditImage(draft.textEditImage || null);
      setTextRegions(draft.textRegions || []);
      setActiveTextRegion(draft.textRegions?.[0]?.id || null);
      setProductBlendImage(draft.productBlendImage || null);
      setProductBlendBox(draft.productBlendBox || null);
    }).catch(() => setDraftSaveError(true)).finally(() => setDraftReady(true));

    void (async () => {
      let localHistory: Turn[] = [];
      try {
        localHistory = JSON.parse(
          localStorage.getItem("dialogue-studio-history") || "[]",
        ) as Turn[];
      } catch {}
      try {
        const savedNotify = localStorage.getItem("dialogue-studio-notify");
        if (savedNotify === "0") setNotifyOnComplete(false);
      } catch {}
      try {
        const recipeRes = await fetch("/api/recipes", { cache: "no-store" });
        if (recipeRes.ok) {
          const recipeData = (await recipeRes.json()) as { recipes?: StudioRecipe[] };
          if (Array.isArray(recipeData.recipes)) setRecipes(recipeData.recipes);
        }
      } catch {}
      try {
        const response = await fetch("/api/history", { cache: "no-store" });
        if (!response.ok) throw new Error("无法读取共享历史记录。");
        const data = (await response.json()) as { items?: Turn[] };
        saveTurns(mergeHistory(data.items || [], localHistory, turnsRef.current));
      } catch {
        turnsRef.current = retainStudioHistory(mergeHistory(localHistory, turnsRef.current));
        setTurns(turnsRef.current);
      }
    })();
    try {
      const saved = JSON.parse(
        localStorage.getItem("dialogue-studio-work") || "null",
      ) as {
        pending?: SavedGenerationJob;
        queued?: SavedGenerationJob[];
      } | null;
      const restore = (job: SavedGenerationJob | undefined) =>
        restorePendingJob(
          job,
          job?.apiSource === "apilio"
            ? restoredApilioKey
            : job?.apiSource === "goapi"
              ? restoredGoapiKey
              : isBflModel(job?.modelId)
                ? restoredBflKey
                : restoredKey,
        );
      const restoredPending = restore(saved?.pending);
      if (restoredPending) void runJob(restoredPending, true);
      for (const savedJob of saved?.queued || []) {
        const job = restore(savedJob);
        if (job) void runJob(job, Boolean(job.serverStartedAt));
      }
    } catch {
      clearSavedWork();
    }
  }, []);
  useLayoutEffect(() => {
    if (!draftReady) return;
    const form: StudioDraftForm = {
      prompt, apiSource, model, ratioName, resolution, quality, count,
      mode: studioMode, productBlendPrompt,
    };
    try {
      localStorage.setItem(studioDraftFormKey, JSON.stringify(form));
    } catch {
      setDraftSaveError(true);
    }
  }, [draftReady, prompt, apiSource, model, ratioName, resolution, quality, count, studioMode, productBlendPrompt]);

  useLayoutEffect(() => {
    if (!draftReady) return;
    let clear: string | null = null;
    try { clear = localStorage.getItem(studioDraftClearKey); } catch {}
    void saveDraftImages<StudioDraftImages>({
      attachments, textEditImage, textRegions, productBlendImage, productBlendBox,
    }).then(() => {
      if (clear && localStorage.getItem(studioDraftClearKey) === clear)
        localStorage.removeItem(studioDraftClearKey);
    }).catch(() => setDraftSaveError(true));
  }, [draftReady, attachments, textEditImage, textRegions, productBlendImage, productBlendBox]);

  useEffect(() => {
    const modelRequest = modelRequestGateRef.current.begin(apiSource);
    if (apiSource === "bfl") {
      setModelOptions(bflModels);
      if (!bflModels.some((item) => item.id === model))
        setModel(preferredModelFor("bfl", bflModels));
      if (resolution === "4K") setResolution("2K");
      return;
    }
    const providerModels = apiSource === "apilio"
      ? apilioModels
      : apiSource === "goapi"
        ? goapiModels
        : cherryModels;
    const providerKey = apiSource === "apilio"
      ? apilioApiKey
      : apiSource === "goapi"
        ? goapiApiKey
        : apiKey;
    setModelOptions(providerModels);
    if (!providerKey.trim() && !providerModels.some((item) => item.id === model))
      setModel(preferredModelFor(apiSource, providerModels));
    if (!providerKey.trim()) return;
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apiKey: providerKey, apiSource }),
        });
        const data = (await response.json()) as {
          models?: typeof fallbackModels;
        };
        if (!modelRequestGateRef.current.isCurrent(modelRequest)) return;
        if (response.ok && data.models?.length) {
          if (apiSource === "apilio") setApilioModels(data.models);
          else if (apiSource === "goapi") setGoapiModels(data.models);
          else setCherryModels(data.models);
          if (apiSource === "apilio" || apiSource === "goapi") {
            try {
              localStorage.setItem(
                apiProvider(apiSource).modelsStorageKey,
                JSON.stringify(data.models),
              );
            } catch {}
          }
          const nextModelOptions = apiSource === "apilio" && studioMode === "image-upscale"
            ? imageUpscaleModelOptions(data.models)
            : data.models;
          setModelOptions(nextModelOptions);
          const upscaleDefault = apiSource === "apilio" && studioMode === "image-upscale"
            ? preferredImageUpscaleModel(nextModelOptions)
            : "";
          setModel((current) => nextModelOptions.some((item) => item.id === current)
            ? current
            : upscaleDefault || preferredModelFor(apiSource, nextModelOptions));
        }
      } catch {}
    }, 450);
    return () => window.clearTimeout(timer);
  }, [apiKey, apilioApiKey, goapiApiKey, apiSource]);
  useEffect(() => {
    if (!panel) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-floating-panel]")) return;
      setPanel(null);
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanel(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [panel]);
  useEffect(() => {
    if (!actionMenu) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest("[data-result-menu]"))
        setActionMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActionMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [actionMenu]);
  useEffect(() => {
    if (!recentMenu) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest("[data-recent-menu]"))
        setRecentMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRecentMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [recentMenu]);
  useEffect(() => {
    if (!preview) return;
    const navigate = (direction: number) => {
      setPreview((current) => {
        if (!current) return null;
        const images =
          activeGenerations.find(({ job }) => job.queueId === current.turnId)?.images ||
          turns.find((item) => item.id === current.turnId)?.images;
        if (!images?.length) return null;
        return {
          ...current,
          index: (current.index + direction + images.length) % images.length,
        };
      });
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(null);
      if (event.key === "ArrowLeft") navigate(-1);
      if (event.key === "ArrowRight") navigate(1);
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [preview, turns, activeGenerations]);
  useEffect(() => {
    if (!referencePreview) return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") setReferencePreview(null);
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        setReferencePreview((current) =>
          current
            ? {
                ...current,
                index:
                  (current.index + direction + current.references.length) %
                  current.references.length,
              }
            : null,
        );
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [referencePreview]);
  useLayoutEffect(() => {
    if (!turns.length && !busy) return;
    const saved = restoredScrollTop.current;
    if (saved !== null) {
      restoredScrollTop.current = null;
      window.scrollTo({ top: saved, behavior: "auto" });
      return;
    }
    conversationEnd.current?.scrollIntoView({
      behavior: initialBottomPositioned.current ? "smooth" : "auto",
      block: "end",
    });
    initialBottomPositioned.current = true;
  }, [turns.length, busy, activeGenerations.length]);

  const activeModel = modelOptions.find((item) => item.id === model) ||
    modelOptions[0] || {
      id: "",
      name: "请选择模型",
      note: "填写 API Key 后读取模型",
      mark: "◇",
    };
  const modelGroups = Array.from(
    modelOptions
      .reduce((groups, item) => {
        const vendor = modelVendor(item.id, item.name);
        const current = groups.get(vendor.key);
        if (current) current.models.push(item);
        else groups.set(vendor.key, { vendor, models: [item] });
        return groups;
      }, new Map<string, { vendor: ModelVendor; models: typeof modelOptions }>())
      .values(),
  );
  const activePreview = activeGenerations.find(({ job }) => job.queueId === preview?.turnId);
  const previewTurn = activePreview
    ? { images: activePreview.images, createdAt: activePreview.job.submittedAt || 0 }
    : turns.find((turn) => turn.id === preview?.turnId);
  const conversationEntries = [
    ...turns.map((turn) => ({ createdAt: turn.createdAt, turn })),
    ...activeGenerations.filter(({ hidden }) => !hidden).map((active) => ({
      createdAt: active.job.submittedAt || 0,
      active,
    })),
  ].sort((first, second) => first.createdAt - second.createdAt);
  const latestTurns = [...turns].reverse().filter((turn) =>
    (!favoritesOnly || turn.favorite) && matchesStudioHistory(turn, historyQuery),
  );
  const priorityTurnIds = new Set(turns.slice(-2).map((turn) => turn.id));
  const comparisonImages = comparison.flatMap(({ turnId, index }) => {
    const turn = turns.find((item) => item.id === turnId);
    return turn?.images[index] ? [{ turn, index, src: turn.images[index] }] : [];
  });
  const hasTextEdits = hasPendingReplacement(textRegions);
  const showGenerationSettings = studioMode !== "text-edit" || hasTextEdits;
  const showGenerationPrice = showGenerationSettings && !recognizingText;
  const textEditAction = !textEditImage ? "上传图片"
    : recognizingText ? "识别中…"
    : hasTextEdits ? "生成改字"
    : !textRegions.length ? "识别文字" : "填写替换文字";
  function toggleComparison(turnId: string, index: number) {
    const selected = comparisonImages.map(({ turn, index }) => ({ turnId: turn.id, index }));
    const exists = selected.some((item) => item.turnId === turnId && item.index === index);
    if (exists) {
      setComparison(selected.filter((item) => item.turnId !== turnId || item.index !== index));
      return;
    }
    const next = [...selected.slice(-1), { turnId, index }];
    setComparison(next);
    if (next.length === 2) setComparisonOpen(true);
  }

  const estimateModelId = (studioMode === "text-edit" || studioMode === "product-blend") && !isGptImage2(model)
    ? initialDefaultModels[apiSource === "bfl" ? "cherryin" : apiSource]
    : model;
  const estimateModel = apiSource === "apilio"
    ? apilioModels.find((item) => item.id === estimateModelId)
    : undefined;
  const estimatedUnitPrice = estimateModel?.fixedUnitPrice;
  const estimatedCount = generationCountForMode(studioMode, count);
  function saveKey(value: string) {
    setApiKey(value);
    localStorage.setItem("dialogue-studio-api-key", value);
  }
  function saveBflKey(value: string) {
    setBflApiKey(value);
    localStorage.setItem("dialogue-studio-bfl-api-key", value);
  }
  function saveApilioKey(value: string) {
    setApilioApiKey(value);
    localStorage.setItem("dialogue-studio-apilio-api-key", value);
  }
  function saveGoapiKey(value: string) {
    setGoapiApiKey(value);
    localStorage.setItem(apiProvider("goapi").keyStorageKey, value);
  }
  function selectApiSource(source: ApiSource) {
    setApiSource(source);
    setSettingsSource(source);
    localStorage.setItem("dialogue-studio-api-source", source);
    const nextModels =
      source === "bfl"
        ? bflModels
        : source === "apilio"
          ? apilioModels
          : source === "goapi"
            ? goapiModels
          : cherryModels;
    setModelOptions(nextModels);
    setModel(preferredModelFor(source, nextModels));
    if (source !== "apilio" && resolution === "自适应") setResolution("2K");
    else if (source === "bfl" && resolution === "4K") setResolution("2K");
  }
  function selectDefaultModel(modelId: string) {
    setModel(modelId);
    localStorage.setItem(preferredModelStorageKey(apiSource), modelId);
    if (isBflModel(modelId) && resolution === "4K") setResolution("2K");
    setPanel(null);
  }
  function saveExpandedModelVendors(next: Record<ApiSource, string[]>) {
    setExpandedModelVendors(next);
    localStorage.setItem(
      "dialogue-studio-expanded-model-vendors",
      JSON.stringify(next),
    );
  }
  function openModelPanel() {
    if (panel === "model") {
      setPanel(null);
      return;
    }
    const selectedVendor = activeModel.id
      ? modelVendor(activeModel.id, activeModel.name).key
      : modelGroups[0]?.vendor.key;
    if (
      selectedVendor &&
      !expandedModelVendors[apiSource].includes(selectedVendor)
    ) {
      saveExpandedModelVendors({
        ...expandedModelVendors,
        [apiSource]: [...expandedModelVendors[apiSource], selectedVendor],
      });
    }
    setPanel("model");
  }
  function toggleModelVendor(vendorKey: string) {
    const sourceVendors = expandedModelVendors[apiSource];
    const nextSourceVendors = sourceVendors.includes(vendorKey)
      ? sourceVendors.filter((key) => key !== vendorKey)
      : [...sourceVendors, vendorKey];
    saveExpandedModelVendors({
      ...expandedModelVendors,
      [apiSource]: nextSourceVendors,
    });
  }
  function insertReferenceMention(index: number) {
    const input = promptInput.current;
    const start = input?.selectionStart ?? prompt.length;
    const end = input?.selectionEnd ?? start;
    const mention = `@图${index + 1} `;
    const replaceStart =
      start > 0 && prompt.charAt(start - 1) === "@" ? start - 1 : start;
    const next = `${prompt.slice(0, replaceStart)}${mention}${prompt.slice(end)}`;
    setPrompt(next);
    setPanel(null);
    window.requestAnimationFrame(() => {
      if (!input) return;
      const caret = replaceStart + mention.length;
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  }
  function changePrompt(value: string, caret: number | null) {
    setPrompt(value);
    if (caret !== null && value.charAt(caret - 1) === "@") setPanel("mentions");
  }
  function openProviderBalance(source: ApiSource) {
    window.open(apiProvider(source).balanceURL, "_blank", "noopener,noreferrer");
  }
  function newChat() {
    if (!draftReady) return;
    markDraftImagesCleared("all");
    setPrompt("");
    setAttachments([]);
    setTextEditImage(null);
    setTextRegions([]);
    setActiveTextRegion(null);
    ocrRequestRef.current += 1;
    setRecognizingText(false);
    setOcrProgress(0);
    setTextEditWorkspaceExpanded(true);
    setProductBlendImage(null);
    setProductBlendBox(null);
    setProductBlendPrompt("");
    setProductBlendWorkspaceExpanded(true);
    setError("");
    setPanel(null);
  }

  function resetTextEditDraft() {
    ocrRequestRef.current += 1;
    setTextEditImage(null);
    setTextRegions([]);
    setActiveTextRegion(null);
    setRecognizingText(false);
    setOcrProgress(0);
    setTextEditWorkspaceExpanded(true);
    setError("");
    if (fileInput.current) fileInput.current.value = "";
  }

  function resetProductBlendDraft() {
    setProductBlendImage(null);
    setProductBlendBox(null);
    setProductBlendPrompt("");
    setProductBlendWorkspaceExpanded(true);
    setError("");
    if (fileInput.current) fileInput.current.value = "";
  }

  function switchStudioMode(next: StudioMode) {
    setStudioMode(next);
    setPanel(null);
    setError("");
    if (next === "text-edit") {
      const source = preferredTextEditSource(textEditImage, attachments);
      if (source && !textEditImage) {
        setTextEditImage(source);
        setTextEditWorkspaceExpanded(true);
      }
    }
    if (next === "product-blend") {
      const source = productBlendImage || attachments[0] || textEditImage;
      if (source && !productBlendImage) setProductBlendImage(source);
      setProductBlendWorkspaceExpanded(true);
    }
    if (next === "image-upscale") {
      const source = attachments[0] || productBlendImage || textEditImage;
      if (source) setAttachments([source]);
      setRatioName("智能");
      setSize(ratios[0].value);
      if (resolution === "1K") setResolution("2K");
      selectApiSource("apilio");
      const upscaleOptions = imageUpscaleModelOptions(apilioModels);
      setModelOptions(upscaleOptions);
      setModel(preferredImageUpscaleModel(upscaleOptions));
    }
    if ((next === "text-edit" || next === "product-blend") && apiSource === "bfl") {
      const nextSource: ApiSource = apilioApiKey.trim() ? "apilio" : "cherryin";
      setApiSource(nextSource);
      const options = nextSource === "apilio" ? apilioModels : cherryModels;
      setModelOptions(options);
      setModel(initialDefaultModels[nextSource]);
    } else if ((next === "text-edit" || next === "product-blend") && !isGptImage2(model)) {
      setModel(initialDefaultModels[apiSource]);
    }
  }

  async function recognizeTextEditSource(image: Attachment) {
    const requestId = ocrRequestRef.current + 1;
    ocrRequestRef.current = requestId;
    setTextEditImage(image);
    setTextEditWorkspaceExpanded(true);
    setTextRegions([]);
    setActiveTextRegion(null);
    setRecognizingText(true);
    setOcrProgress(0);
    setError("");
    try {
      const regions = await recognizeImageText(image.data, setOcrProgress);
      if (ocrRequestRef.current !== requestId) return;
      setTextRegions(regions);
      setActiveTextRegion(regions[0]?.id || null);
      if (!regions.length)
        setError("没有识别到文字，请在图片上拖动，手动框选要修改的位置。");
    } catch (ocrError) {
      if (ocrRequestRef.current !== requestId) return;
      setError(ocrError instanceof Error ? `文字识别失败：${ocrError.message}` : "文字识别失败，请手动框选文字区域。");
    } finally {
      if (ocrRequestRef.current === requestId) setRecognizingText(false);
    }
  }

  async function setTextEditSource(file: File) {
    const requestId = ++ocrRequestRef.current;
    setRecognizingText(false);
    const image = { name: file.name, data: await readFile(file) };
    if (ocrRequestRef.current !== requestId) return;
    setTextEditImage(image);
    setTextEditWorkspaceExpanded(true);
    setTextRegions([]);
    setActiveTextRegion(null);
    setError("");
  }
  async function setProductBlendSource(file: File) {
    setProductBlendImage({ name: file.name, data: await readFile(file) });
    setProductBlendBox(null);
    setProductBlendPrompt("");
    setProductBlendWorkspaceExpanded(true);
    setError("");
  }
  function saveTurns(items: Turn[]) {
    turnsRef.current = persistHistory(items);
    setTurns(turnsRef.current);
  }
  function deleteTurn(id: string) {
    saveTurns(turnsRef.current.filter((turn) => turn.id !== id));
    setActionMenu(null);
    setRecentMenu(null);
  }
  function toggleFavorite(id: string) {
    saveTurns(turnsRef.current.map((turn) =>
      turn.id === id ? { ...turn, favorite: !turn.favorite } : turn,
    ));
  }
  function clearHistory() {
    saveTurns(turnsRef.current.filter((turn) => turn.favorite));
    setClearConfirm(false);
    setRecentMenu(null);
  }
  async function addFiles(incoming: File[]) {
    const target = imageIntakeTarget(studioMode);
    if (target === "text-edit") {
      const file = incoming.find((item) => item.type.startsWith("image/"));
      if (!file) {
        setError("请拖入 PNG、JPEG 或 WebP 图片");
        return;
      }
      await setTextEditSource(file);
      return;
    }
    if (target === "product-blend") {
      const file = incoming.find((item) => item.type.startsWith("image/"));
      if (!file) {
        setError("请拖入 PNG、JPEG 或 WebP 图片");
        return;
      }
      await setProductBlendSource(file);
      return;
    }
    if (target === "image-upscale") {
      const file = incoming.find((item) => item.type.startsWith("image/"));
      if (!file) {
        setError("请拖入 PNG、JPEG 或 WebP 图片");
        return;
      }
      setAttachments([{ name: file.name, data: await readFile(file) }]);
      setError("");
      return;
    }
    const files = incoming
      .filter((file) => file.type.startsWith("image/"))
      .slice(0, 5 - attachments.length);
    if (!files.length) {
      setError(
        attachments.length >= 5
          ? "最多上传 5 张参考图"
          : "请拖入 PNG、JPEG 或 WebP 图片",
      );
      return;
    }
    const next = await Promise.all(
      files.map(async (file) => ({
        name: file.name,
        data: await readFile(file),
      })),
    );
    setAttachments((current) => [...current, ...next].slice(0, 5));
    setError("");
  }
  function useResultAsReference(image: string, index: number) {
    if (!draftReady) return;
    if (attachments.length >= 5 && !attachments.some((attachment) => attachment.data === image)) {
      setError("最多添加 5 张参考图，请先移除一张。");
      return;
    }
    switchStudioMode("generate");
    setAttachments((current) => current.some((attachment) => attachment.data === image)
      ? current
      : [...current, { data: image, name: `生成图 ${index + 1}` }].slice(0, 5));
    setPreview(null);
    window.requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  }
  function handoffResultToMode(image: string, index: number, target: HandoffTargetMode) {
    if (!draftReady) return;
    const item: Attachment = { data: image, name: `生成图 ${index + 1}` };
    setPreview(null);
    setError("");
    if (target === "text-edit") {
      setTextEditImage(item);
      setTextRegions([]);
      setActiveTextRegion(null);
      setTextEditWorkspaceExpanded(true);
      switchStudioMode("text-edit");
    } else if (target === "product-blend") {
      setProductBlendImage(item);
      setProductBlendBox(null);
      setProductBlendWorkspaceExpanded(true);
      switchStudioMode("product-blend");
    } else {
      setAttachments([item]);
      switchStudioMode("image-upscale");
    }
    window.requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  }
  function reuseTurnParams(turn: Turn) {
    if (!draftReady) return;
    const source = turn.apiSource || sourceForModel(turn.modelId);
    if (source !== apiSource) selectApiSource(source);
    setStudioMode(normalizeStudioMode(turn.mode));
    if (turn.modelId) setModel(turn.modelId);
    const ratio = ratios.find((item) => item.name === turn.ratioName);
    if (ratio) {
      setRatioName(ratio.name);
      setSize(ratio.value);
    }
    if (turn.resolution) setResolution(turn.resolution);
    if (turn.quality) setQuality(turn.quality);
    setPrompt(turn.prompt || "");
    if (turn.attachments?.length) {
      setAttachments(persistentTextEditReferences(turn.attachments));
    }
    setRecentMenu(null);
    setError("");
    window.requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  }
  async function persistRecipes(next: StudioRecipe[]) {
    setRecipes(next);
    try {
      const response = await fetch("/api/recipes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipes: next }),
      });
      if (response.ok) {
        const data = (await response.json()) as { recipes?: StudioRecipe[] };
        if (Array.isArray(data.recipes)) setRecipes(data.recipes);
      }
    } catch {}
  }
  function saveCurrentAsRecipe(name: string) {
    const cleanAttachments = attachments
      .filter((item) => !item.transient && item.role !== "mask")
      .map((item) => ({ name: item.name, data: item.data }));
    const next: StudioRecipe[] = [
      {
        id: `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        prompt,
        mode: studioMode,
        model,
        aspectRatio: ratioName,
        resolution,
        attachments: cleanAttachments.length ? cleanAttachments : undefined,
        createdAt: Date.now(),
      },
      ...recipes,
    ];
    void persistRecipes(next);
  }
  function applyRecipe(recipe: StudioRecipe) {
    if (!draftReady) return;
    if (recipe.mode) switchStudioMode(normalizeStudioMode(recipe.mode as StudioMode));
    if (recipe.model) setModel(recipe.model);
    if (recipe.aspectRatio) {
      const ratio = ratios.find((item) => item.name === recipe.aspectRatio);
      if (ratio) {
        setRatioName(ratio.name);
        setSize(ratio.value);
      }
    }
    if (recipe.resolution) setResolution(recipe.resolution);
    setPrompt(recipe.prompt);
    if (recipe.attachments?.length) {
      setAttachments(recipe.attachments);
    }
    window.requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  }
  function deleteRecipe(id: string) {
    void persistRecipes(recipes.filter((item) => item.id !== id));
  }
  function toggleNotifyOnComplete(enabled: boolean) {
    setNotifyOnComplete(enabled);
    try {
      localStorage.setItem("dialogue-studio-notify", enabled ? "1" : "0");
    } catch {}
    if (enabled && typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().catch(() => {});
    }
  }
  function notifyGenerationFinished(imageCount: number, promptText: string) {
    if (!notifyOnComplete || imageCount <= 0) return;
    if (typeof document === "undefined" || !document.hidden) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(660, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
        setTimeout(() => void ctx.close().catch(() => {}), 400);
      }
    } catch {}
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        const note = new Notification("画室出图完成", {
          body: `已生成 ${imageCount} 张 · ${(promptText || "新作品").slice(0, 36)}`,
        });
        note.onclick = () => {
          window.focus();
          note.close();
        };
      }
    } catch {}
  }
  async function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    await addFiles(Array.from(event.target.files || []));
    event.target.value = "";
  }
  async function pasteImages(event: {
    clipboardData: DataTransfer;
    preventDefault(): void;
  }) {
    const clipboardFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item, index) => {
        const file = item.getAsFile();
        if (!file) return null;
        const extension =
          file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
        return new File(
          [file],
          file.name || `粘贴图片-${Date.now()}-${index + 1}.${extension}`,
          { type: file.type },
        );
      })
      .filter((file): file is File => Boolean(file));
    if (clipboardFiles.length) {
      event.preventDefault();
      await addFiles(clipboardFiles);
      return;
    }

    const html = event.clipboardData.getData("text/html");
    if (!html) return;
    const source = new DOMParser()
      .parseFromString(html, "text/html")
      .querySelector("img")?.src;
    if (
      !source ||
      !(
        source.startsWith("http://") ||
        source.startsWith("https://") ||
        source.startsWith("data:image/")
      )
    )
      return;
    event.preventDefault();
    try {
      if (source.startsWith("data:image/")) {
        const response = await fetch(source);
        const blob = await response.blob();
        const extension =
          blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
        await addFiles([
          new File([blob], `粘贴图片-${Date.now()}.${extension}`, {
            type: blob.type,
          }),
        ]);
      } else {
        const response = await fetch("/api/import-image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: source }),
        });
        if (!response.ok) throw new Error("无法读取网页图片");
        const blob = await response.blob();
        const extension =
          blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
        await addFiles([
          new File([blob], `网页图片-${Date.now()}.${extension}`, {
            type: blob.type,
          }),
        ]);
      }
      setError("");
    } catch {
      setError("这个网页限制了图片复制，请先将图片存到本地后再拖入画室。");
    }
  }
  useEffect(
    () =>
      installPagePasteListener(document, (event) => {
        const pasteEvent = event as ClipboardEvent;
        const clipboardData = pasteEvent.clipboardData;
        if (clipboardData)
          void pasteImages({
            clipboardData,
            preventDefault: () => pasteEvent.preventDefault(),
          });
      }),
  );
  const supplementRequestsRef = useRef(new Set<string>());

  function editSubmittedJob(job: GenerationJob) {
    if (!draftReady) return;
    const source = job.apiSource || sourceForModel(job.modelId);
    if ((prompt.trim() || attachments.length || textEditImage || productBlendImage) &&
        !window.confirm("用这条任务的内容替换当前草稿？原任务会继续运行。")) return;
    if (source !== apiSource) selectApiSource(source);
    setStudioMode(normalizeStudioMode(job.mode));
    if (job.modelId) setModel(job.modelId);
    const ratio = ratios.find((item) => item.name === job.ratioName) || ratios[0];
    setRatioName(ratio.name);
    setSize(ratio.value);
    if (job.resolution) setResolution(job.resolution);
    setQuality(job.quality || "medium");
    setCount(job.count || 1);
    setPrompt(job.prompt);
    setAttachments(persistentTextEditReferences(job.attachments || []));
    ocrRequestRef.current += 1;
    setRecognizingText(false);
    setOcrProgress(0);
    setTextEditImage(job.textEdit?.sourceImage.data ? job.textEdit.sourceImage : null);
    setTextRegions(job.textEdit?.regions || []);
    setActiveTextRegion(job.textEdit?.regions[0]?.id || null);
    setTextEditWorkspaceExpanded(true);
    setProductBlendImage(job.productBlend?.sourceImage.data ? job.productBlend.sourceImage : null);
    setProductBlendBox(job.productBlend?.productBox || null);
    setProductBlendPrompt(job.productBlend?.additionalPrompt || "");
    setProductBlendWorkspaceExpanded(true);
    setPanel(null);
    setError(job.referencesOmitted ? "原参考图暂未取回，可手动补上后再发送。" : "");
    window.requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  }

  async function supplementImages(turn: Turn) {
    const current = turnsRef.current.find((item) => item.id === turn.id);
    const missing = current ? missingImageCount(current) : 0;
    if (!current || !missing || supplementRequestsRef.current.has(turn.id) ||
        [...activeJobsRef.current.values()].some((job) => job.supplementFor === turn.id)) return;
    const source = current.apiSource || sourceForModel(current.modelId);
    const pricedModel = source === "apilio"
      ? apilioModels.find((item) => item.id === current.modelId)
      : undefined;
    const unitPrice = pricedModel?.fixedUnitPrice;
    const estimate = unitPrice === undefined
      ? "这次暂无可靠估价，可能产生费用。"
      : `${pricedModel?.estimatedPricingGroup ? "默认组" : ""}预计 ¥${formatEstimate(unitPrice * missing)}（¥${formatEstimate(unitPrice)}/张）。`;
    if (!window.confirm(`补生成 ${missing} 张？${estimate}已有图片会保留。补图是新的生成请求，请先确认上游没有尚未回传的结果。`)) return;
    supplementRequestsRef.current.add(turn.id);
    try {
      await send(current, missing);
    } finally {
      supplementRequestsRef.current.delete(turn.id);
    }
  }

  async function copyDiagnostics(task: {
    jobId: string;
    modelId?: string;
    size?: string;
    apiSource?: ApiSource;
    createdAt?: number;
    error?: string;
    diagnostics?: string[];
  }) {
    const info = [
      `画室任务：${task.jobId}`,
      `时间：${task.createdAt ? new Date(task.createdAt).toISOString() : "未记录"}`,
      `渠道：${task.apiSource || "未记录"}`,
      `模型：${task.modelId || "未记录"}`,
      `尺寸：${task.size || "未指定"}`,
      `报错：${task.error || "未记录"}`,
      ...(task.diagnostics || []).filter((detail) => detail !== task.error),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(info);
      setDiagnosticCopied(task.jobId);
    } catch {
      setError("无法访问剪贴板，请复制卡片上的报错文字。");
    }
  }

  async function send(repeat?: Turn, supplementCount?: number) {
    const isTextEdit = repeat?.mode === "text-edit" || (!repeat && studioMode === "text-edit");
    const isProductBlend = repeat?.mode === "product-blend" || (!repeat && studioMode === "product-blend");
    const isImageUpscale = repeat?.mode === "image-upscale" || (!repeat && studioMode === "image-upscale");
    const textEditState = repeat?.textEdit || (textEditImage ? { sourceImage: textEditImage, regions: textRegions } : undefined);
    const productBlendState = repeat?.productBlend || (
      productBlendImage && productBlendBox
        ? {
            sourceImage: productBlendImage,
            productBox: productBlendBox,
            additionalPrompt: productBlendPrompt,
          }
        : undefined
    );
    if (isTextEdit && !textEditState) {
      setError("请先上传需要改字的图片");
      return;
    }
    if (isTextEdit && !hasPendingReplacement(textEditState?.regions || [])) {
      setError("请至少填写一处要替换的新文字");
      return;
    }
    if (isProductBlend && !productBlendImage && !repeat?.productBlend) {
      setError("请先上传需要溶图的产品场景图");
      return;
    }
    if (isProductBlend && !isValidProductBox(productBlendState?.productBox || null)) {
      setError("请框选图片中的产品区域");
      return;
    }
    const upscaleSource = (repeat?.attachments || attachments)[0];
    if (isImageUpscale && !upscaleSource) {
      setError("请先上传需要放大的图片");
      return;
    }
    let runPrompt = repeat?.prompt || prompt.trim();
    let runAttachments = repeat?.attachments || attachments;
    if (isTextEdit) {
      try {
        const guideImage = await createTextEditGuideImage(
          textEditState!.sourceImage.data,
          textEditState!.regions,
        );
        runPrompt = buildTextEditPrompt(textEditState!.regions, { hasGuide: true });
        runAttachments = [
          textEditState!.sourceImage,
          { name: "文字定位图.png", data: guideImage, transient: true },
        ];
      } catch (guideError) {
        setError(guideError instanceof Error ? guideError.message : "文字定位图生成失败，请重新上传图片");
        return;
      }
    }
    if (isProductBlend) {
      try {
        const maskImage = await createProductBlendMaskImage(
          productBlendState!.sourceImage.data,
          productBlendState!.productBox,
        );
        const prepared = prepareProductBlendInput(productBlendState!, maskImage);
        runPrompt = prepared.prompt;
        runAttachments = prepared.references;
      } catch (guideError) {
        setError(guideError instanceof Error ? guideError.message : "产品编辑蒙版生成失败，请重新上传图片");
        return;
      }
    }
    if (isImageUpscale) {
      const prepared = prepareImageUpscaleInput(upscaleSource!);
      runPrompt = prepared.prompt;
      runAttachments = prepared.references;
    }
    const requestedModel = repeat?.modelId || model;
    const runModel = (isTextEdit || isProductBlend) && !isGptImage2(requestedModel)
      ? initialDefaultModels[apiSource === "bfl" ? "cherryin" : apiSource]
      : requestedModel;
    const runApiSource =
      repeat?.apiSource || (repeat ? sourceForModel(runModel) : apiSource);
    const runModelName = repeat?.modelName || (
      runModel === requestedModel
        ? activeModel.name
        : (modelOptions.find((item) => item.id === runModel)?.name || "GPT Image 2")
    );
    const runRatio = isProductBlend || isImageUpscale ? "智能" : repeat?.ratioName || ratioName;
    const requestedResolution = repeat?.resolution || resolution;
    const runResolution =
      isBflModel(runModel)
        ? requestedResolution === "4K" ? "2K" : requestedResolution
        : modelSuffixResolution(runModel) || requestedResolution;
    const runApiKey =
      runApiSource === "bfl"
        ? bflApiKey.trim()
        : runApiSource === "apilio"
          ? apilioApiKey.trim()
          : runApiSource === "goapi"
            ? goapiApiKey.trim()
          : apiKey.trim();
    if (!runApiKey) {
      setSettingsSource(runApiSource);
      setPanel("settings");
      setError(
        runApiSource === "bfl"
          ? "请先填写 Black Forest Labs API Key"
          : runApiSource === "apilio"
            ? "请先填写 Apilio API Key"
            : runApiSource === "goapi"
              ? "请先填写 GoAPI Key"
            : "请先填写 CherryIN API Key",
      );
      return;
    }
    if (!runModel) {
      setPanel("model");
      setError("当前 API 尚未读取到可用图片模型");
      return;
    }
    // Resolution is not just display metadata: turn it into the actual pixel size
    // sent to CherryIN. Recompute old repeated turns too, because older records
    // stored a 1024-based size even when their label said 2K.
    const outputResolution = outputResolutionForSelection(
      runApiSource,
      runResolution,
      runModel,
    );
    const runSize = supplementCount ? repeat?.size : !outputResolution
      ? undefined
      : runRatio === "智能"
        ? await intelligentOutputSize(runAttachments, outputResolution, runModel)
        : fixedOutputSize(runRatio, outputResolution, runModel);
    const runCount = generationCountForMode(
      isTextEdit ? "text-edit" : isProductBlend ? "product-blend" : isImageUpscale ? "image-upscale" : "generate",
      supplementCount ?? (repeat?.count || count),
    );
    if (!runPrompt) {
      setError("请输入创作内容");
      return;
    }
    if (
      repeat &&
      !runAttachments.length &&
      (/@图\d/.test(runPrompt) || /edit/i.test(runModel))
    ) {
      setError(
        "这条旧记录没有保存参考图，请重新上传参考图后再生成。新记录将自动保存参考图。",
      );
      return;
    }
    const job: GenerationJob = {
      queueId: crypto.randomUUID(),
      apiKey: runApiKey,
      apiSource: runApiSource,
      quality: supplementCount ? repeat?.quality || quality : quality,
      supplementFor: supplementCount ? repeat?.id : undefined,
      prompt: runPrompt,
      modelId: runModel,
      modelName: runModelName,
      ratioName: runRatio,
      size: runSize,
      resolution: runResolution,
      count: runCount,
      attachments: runAttachments,
      submittedAt: Date.now(),
      mode: isTextEdit ? "text-edit" : isProductBlend ? "product-blend" : isImageUpscale ? "image-upscale" : "generate",
      textEdit: isTextEdit ? textEditState : undefined,
      productBlend: isProductBlend ? productBlendState : undefined,
    };
    setError("");
    setPanel(null);
    if (shouldCollapseTextEditWorkspace(isTextEdit, Boolean(repeat))) {
      setTextEditWorkspaceExpanded(false);
    }
    if (shouldCollapseProductBlendWorkspace(isProductBlend, Boolean(repeat))) {
      setProductBlendWorkspaceExpanded(false);
    }
    if (!repeat) {
      if (studioMode === "generate") {
        markDraftImagesCleared("attachments");
        setPrompt("");
        setAttachments([]);
      }
    }
    await runJob(job);
  }
  async function runJob(job: GenerationJob, resume = false) {
    const { queueId } = job;
    if (checkingJobsRef.current.has(queueId)) return;
    checkingJobsRef.current.add(queueId);
    const submittedAt = job.submittedAt || Date.now();
    let activeJob = {
      ...job,
      submittedAt,
      serverStartedAt: job.serverStartedAt || Date.now(),
    };
    const saveActiveJob = () => {
      activeJobsRef.current.set(queueId, activeJob);
      persistWork([...activeJobsRef.current.values()]);
    };
    saveActiveJob();
    setActiveGenerations((current) => {
      if (current.some((active) => active.job.queueId === queueId)) {
        return current.map((active) => active.job.queueId === queueId
          ? { ...active, issue: undefined }
          : active);
      }
      return [...current, { job: activeJob, images: activeJob.receivedImages || [], hidden: false }];
    });
    const updateGeneration = (update: (active: ActiveGeneration) => ActiveGeneration) =>
      setActiveGenerations((current) => current.map((active) =>
        active.job.queueId === queueId ? update(active) : active,
      ));
    const onProgress = (images: string[], references?: unknown[]) => {
      const received = activeJob.receivedImages || [];
      const imagesChanged = images.length >= received.length &&
        (images.length !== received.length || received.some((image, index) => image !== images[index]));
      const previous = persistentTextEditReferences(activeJob.attachments || []);
      const archived = references as Attachment[] | undefined;
      const referencesChanged = Boolean(archived?.length &&
        (activeJob.referencesOmitted || archived.length !== previous.length ||
         archived.some((reference, index) => reference.data !== previous[index]?.data)));
      if (!imagesChanged && !referencesChanged) return;
      activeJob = { ...activeJob, receivedImages: imagesChanged ? images : received };
      if (archived?.length && referencesChanged) {
        activeJob = {
          ...activeJob,
          attachments: archived,
          referencesOmitted: false,
          textEdit: activeJob.textEdit && { ...activeJob.textEdit, sourceImage: archived[0] },
          productBlend: activeJob.productBlend && { ...activeJob.productBlend, sourceImage: archived[0] },
        };
      }
      saveActiveJob();
      const updated = activeJob;
      updateGeneration((active) => ({ ...active, job: updated, images: updated.receivedImages || [] }));
    };
    let keepForRecovery = true;
    const pause = (issue: string) => updateGeneration((active) => ({ ...active, issue }));
    let diagnostics: string[] | undefined;
    try {
      if (!resume && job.referencesOmitted)
        throw new JobSubmissionRejected(
          "排队任务的参考图未保存在浏览器中，请重新上传参考图后再生成。",
        );
      if (!resume) {
        try {
          await createServerJob(job);
          activeJob = { ...activeJob, serverStartedAt: Date.now() };
          saveActiveJob();
        } catch (error) {
          if (error instanceof JobSubmissionRejected) throw error;
          // A lost POST response still may mean generation was accepted.
        }
      }
      let data = await waitForServerJob(queueId, onProgress);
      if (pageUnloadingRef.current) return;
      if ((resume || data.interruptedByRestart) && data.status === "interrupted" && data.recoverable) {
        const source = job.apiSource || sourceForModel(job.modelId);
        const key = localStorage.getItem(apiProvider(source).keyStorageKey)?.trim() || job.apiKey.trim();
        if (!key) {
          pause("请在设置中填写该渠道的 API Key，再继续查询原任务。");
          return;
        }
        await resumeServerJob(queueId, key);
        data = await waitForServerJob(queueId, onProgress);
        if (pageUnloadingRef.current) return;
      }
      if ((data.status === "interrupted" && data.recoverable) ||
          data.status === "unavailable" || data.status === "missing") {
        const label = data.status === "unavailable" ? "暂时无法查询"
          : "结果待确认";
        pause(data.error ? `${label} · ${data.error}` : label);
        return;
      }
      const images = activeJob.receivedImages || [];
      const completedCount = images.length;
      diagnostics = data.diagnostics;
      if (data.status === "failed" && completedCount === 0)
        throw new JobSubmissionRejected(data.error || "生成失败");
      const unconfirmed = data.status === "interrupted";
      const requestedCount = job.count || 1;
      const timing = generationTiming(submittedAt, activeJob.serverStartedAt, Date.now());
      const turn: Turn = {
        id: queueId,
        prompt: job.prompt || "",
        images,
        createdAt: submittedAt,
        generationDurationMs: timing.generationDurationMs,
        queueWaitMs: timing.queueWaitMs,
        apiSource: job.apiSource || sourceForModel(job.modelId),
        modelId: job.modelId,
        modelName: job.modelName,
        ratioName: job.ratioName,
        size: job.size,
        resolution: job.resolution,
        count: completedCount,
        requestedCount,
        diagnostics,
        quality: job.quality,
        status: unconfirmed ? "unconfirmed" : undefined,
        error: unconfirmed
          ? "剩余图片未取得上游任务编号，结果待确认。"
          : completedCount < requestedCount
          ? partialGenerationMessage(job.apiSource || sourceForModel(job.modelId), requestedCount, completedCount, data.error)
          : undefined,
        attachments: data.references || persistentTextEditReferences(job.attachments || []),
        mode: job.mode,
        textEdit: job.textEdit ? {
          ...job.textEdit,
          sourceImage: data.references?.[0] || job.textEdit.sourceImage,
        } : undefined,
        productBlend: job.productBlend ? {
          ...job.productBlend,
          sourceImage: data.references?.[0] || job.productBlend.sourceImage,
        } : undefined,
      };
      const original = turnsRef.current.find((item) => item.id === job.supplementFor);
      if (original && !original.supplementedJobs?.includes(queueId)) {
        const target = original.images.length + missingImageCount(original);
        const merged = [...new Set([...original.images, ...images])];
        saveTurns(mergeHistory(turnsRef.current, [{
          ...original,
          images: merged,
          count: merged.length,
          requestedCount: target,
          supplementedJobs: [...(original.supplementedJobs || []), queueId],
          diagnostics: [...new Set([...(original.diagnostics || []), ...(diagnostics || [])])].slice(-12),
          status: unconfirmed ? "unconfirmed" : original.status,
          error: unconfirmed ? turn.error : merged.length < target
            ? partialGenerationMessage(job.apiSource || sourceForModel(job.modelId), target, merged.length, data.error)
            : undefined,
        }]));
      } else if (!original) {
        saveTurns(mergeHistory(turnsRef.current, [turn]));
      }
      if (images.length > 0) {
        notifyGenerationFinished(images.length, turn.prompt);
      }
      keepForRecovery = false;
    } catch (e) {
      if (pageUnloadingRef.current) return;
      const message = e instanceof Error ? e.message : "无法读取任务状态。";
      if (!(e instanceof JobSubmissionRejected)) {
        pause(`暂时无法查询 · ${message}`);
        return;
      }
      const failedTurn: Turn = {
        id: queueId,
        prompt: job.prompt || "",
        images: [],
        createdAt: submittedAt,
        ...generationTiming(submittedAt, activeJob.serverStartedAt, Date.now()),
        apiSource: job.apiSource || sourceForModel(job.modelId),
        modelId: job.modelId,
        modelName: job.modelName,
        ratioName: job.ratioName,
        size: job.size,
        resolution: job.resolution,
        count: job.count || 1,
        attachments: persistentTextEditReferences(job.attachments || []),
        mode: job.mode,
        textEdit: job.textEdit,
        productBlend: job.productBlend,
        status: "failed",
        diagnostics,
        error: message,
      };
      saveTurns(mergeHistory(turnsRef.current, [failedTurn]));
      keepForRecovery = false;
    } finally {
      checkingJobsRef.current.delete(queueId);
      if (!keepForRecovery && !pageUnloadingRef.current) {
        activeJobsRef.current.delete(queueId);
        persistWork([...activeJobsRef.current.values()]);
        setActiveGenerations((current) => current.filter(({ job }) => job.queueId !== queueId));
      }
    }
  }
  const composer = (
    <div
      ref={composerRef}
      inert={!draftReady}
      className={dragActive ? "prompt-card dragging-files" : "prompt-card"}
      onDragEnter={(event) => {
        event.preventDefault();
        setDragActive(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragActive(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragActive(false);
        void addFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {dragActive && (
        <div className="drop-overlay">
          <strong>{studioMode === "text-edit" ? "松开即可识别文字" : studioMode === "product-blend" ? "松开即可框选产品" : studioMode === "image-upscale" ? "松开即可选择放大图片" : "松开即可批量上传"}</strong>
          <span>{studioMode === "generate" ? "支持 PNG、JPEG、WebP · 最多 5 张" : "支持 PNG、JPEG、WebP · 每次 1 张"}</span>
        </div>
      )}
      <StudioRecipesBar
        recipes={recipes}
        canSave={Boolean(prompt.trim() || attachments.length)}
        onApply={applyRecipe}
        onSave={saveCurrentAsRecipe}
        onDelete={deleteRecipe}
      />
      <div className="prompt-top">
        <button
          className={
            (studioMode === "text-edit" ? textEditImage : studioMode === "product-blend" ? productBlendImage : attachments.length)
              ? "upload-tile has-image"
              : "upload-tile"
          }
          aria-label={studioMode === "text-edit" && textEditImage ? "更换改字图片" : studioMode === "generate" ? "上传参考图" : "上传图片"}
          onClick={() => fileInput.current?.click()}
        >
          {studioMode === "text-edit" && textEditImage ? (
            <>
              <span className="upload-stack">
                <img src={textEditImage.data} alt={textEditImage.name} />
              </span>
              <b>↻</b>
            </>
          ) : studioMode === "product-blend" && productBlendImage ? (
            <>
              <span className="upload-stack">
                <img src={productBlendImage.data} alt={productBlendImage.name} />
              </span>
              <b>↻</b>
            </>
          ) : studioMode === "image-upscale" && attachments[0] ? (
            <>
              <span className="upload-stack">
                <img src={attachments[0].data} alt={attachments[0].name} />
              </span>
              <b>↻</b>
            </>
          ) : studioMode === "generate" && attachments[0] ? (
            <>
              <span className="upload-stack">
                {attachments.slice(0, 3).map((item, index) => (
                  <img
                    key={`${item.name}-${index}`}
                    src={item.data}
                    alt={item.name}
                  />
                ))}
              </span>
              <b>＋</b>
            </>
          ) : (
            "＋"
          )}
        </button>
        {studioMode === "generate" ? (
          <textarea
            ref={promptInput}
            value={prompt}
            onChange={(e) =>
              changePrompt(e.target.value, e.currentTarget.selectionStart)
            }
            placeholder="上传参考图、输入文字，描述你想生成的图片。"
            rows={3}
          />
        ) : studioMode === "text-edit" ? (
          <div className="text-edit-intro">
            <strong>{textEditImage ? textEditWorkspaceExpanded ? "选择图片中的文字" : "图片改字任务已提交" : "上传一张需要改字的图片"}</strong>
            <span>{!textEditImage
              ? "程序会在本机识别文字，不消耗 Image 2 额度。"
              : !textEditWorkspaceExpanded
                ? "编辑内容已收起，可在下方查看当前任务进度。"
                : recognizingText
                  ? "正在本机识别文字。"
                  : textRegions.length
                    ? "选择文字框，填写替换内容后即可生成。"
                    : "点击「识别文字」，或直接在图上框选要修改的文字。"}</span>
            {textEditImage && !textEditWorkspaceExpanded && (
              <button
                type="button"
                className="text-edit-expand"
                onClick={() => setTextEditWorkspaceExpanded(true)}
              >
                展开编辑内容
              </button>
            )}
          </div>
        ) : studioMode === "product-blend" ? (
          <div className="text-edit-intro">
            <strong>{productBlendImage ? productBlendWorkspaceExpanded ? "框选图片中的产品" : "产品溶图任务已提交" : "上传一张需要溶图的产品场景图"}</strong>
            <span>{productBlendImage ? productBlendWorkspaceExpanded ? "框选产品后，按照统一融合标准直接生成。" : "溶图设置已收起，可在下方查看当前任务进度。" : "程序会根据背景光影重新融合产品。"}</span>
            {productBlendImage && !productBlendWorkspaceExpanded && (
              <button type="button" className="text-edit-expand" onClick={() => setProductBlendWorkspaceExpanded(true)}>展开溶图设置</button>
            )}
          </div>
        ) : (
          <div className="text-edit-intro">
            <strong>{attachments[0] ? "已选择需要放大的图片" : "上传一张需要放大的图片"}</strong>
            <span>{attachments[0] ? "将优先忠实提升清晰度，仅对不足的细节进行克制补全。" : "自动保留原图比例，可输出 2K 或 4K。"}</span>
          </div>
        )}
      </div>
      {studioMode === "generate" && !!attachments.length && (
        <div className="attachments">
          {attachments.map((item, index) => (
            <div className="attachment-chip" key={`${item.name}-${index}`}>
              <button
                className="attachment-name"
                type="button"
                onClick={() => insertReferenceMention(index)}
              >
                <img src={item.data} alt="" />
                <span>
                  <b>@图{index + 1}</b>
                  {item.name}
                </span>
              </button>
              <div className="attachment-preview">
                <strong>{item.name}</strong>
                <img src={item.data} alt={item.name} />
              </div>
              <button
                className="attachment-remove"
                aria-label={`移除 ${item.name}`}
                onClick={() =>
                  setAttachments((items) => items.filter((_, i) => i !== index))
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {studioMode === "text-edit" && textEditImage && textEditWorkspaceExpanded && (
        <TextEditWorkspace
          image={textEditImage}
          regions={textRegions}
          activeId={activeTextRegion}
          recognizing={recognizingText}
          progress={ocrProgress}
          onBack={resetTextEditDraft}
          onActiveChange={setActiveTextRegion}
          onRegionsChange={setTextRegions}
        />
      )}
      {studioMode === "product-blend" && productBlendImage && productBlendWorkspaceExpanded && (
        <ProductBlendWorkspace
          image={productBlendImage}
          box={productBlendBox}
          additionalPrompt={productBlendPrompt}
          onBoxChange={setProductBlendBox}
          onAdditionalPromptChange={setProductBlendPrompt}
          onBack={resetProductBlendDraft}
          onSubmit={() => void send()}
        />
      )}
      <div className="prompt-tools">
        <div className="mode-segmented" role="tablist" aria-label="创作模式">
          <button
            role="tab"
            aria-selected={studioMode === "generate"}
            className={studioMode === "generate" ? "tool active" : "tool"}
            onClick={() => switchStudioMode("generate")}
          >
            图片生成
          </button>
          <button
            role="tab"
            aria-selected={studioMode === "text-edit"}
            className={studioMode === "text-edit" ? "tool active" : "tool"}
            onClick={() => switchStudioMode("text-edit")}
          >
            图片改字
          </button>
          <button
            role="tab"
            aria-selected={studioMode === "product-blend"}
            className={studioMode === "product-blend" ? "tool active" : "tool"}
            onClick={() => switchStudioMode("product-blend")}
          >
            产品溶图
          </button>
          <button
            role="tab"
            aria-selected={studioMode === "image-upscale"}
            className={studioMode === "image-upscale" ? "tool active" : "tool"}
            onClick={() => switchStudioMode("image-upscale")}
          >
            图片放大
          </button>
        </div>
        {showGenerationSettings && <span className="tool-divider" aria-hidden="true" />}
        <div className={showGenerationSettings ? "popover-anchor" : "mode-hidden"} data-floating-panel>
          <button
            className={panel === "model" ? "tool selected" : "tool"}
            onClick={openModelPanel}
          >
            {activeModel.name}
          </button>
          {panel === "model" && (
            <div className="popover model-popover">
              <p>
                选择默认模型{" "}
                <small>
                  {apiSource === "bfl"
                    ? "Black Forest Labs"
                    : apiSource === "apilio"
                      ? "Apilio"
                      : apiSource === "goapi"
                        ? "GoAPI"
                        : "CherryIN"}
                </small>
              </p>
              {modelOptions.length ? (
                modelGroups.map(({ vendor, models }) => {
                  const expanded = expandedModelVendors[apiSource].includes(
                    vendor.key,
                  );
                  return (
                    <section className="model-vendor-group" key={vendor.key}>
                      <button
                        className="model-vendor-toggle"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleModelVendor(vendor.key)}
                      >
                        <b className={vendor.logo ? "has-logo" : ""}>
                          {vendor.logo ? (
                            <img src={vendor.logo} alt="" />
                          ) : (
                            vendor.mark
                          )}
                        </b>
                        <span>
                          <strong>{vendor.name}</strong>
                          <small>{models.length} 个模型</small>
                        </span>
                        <i className={expanded ? "expanded" : ""}>⌄</i>
                      </button>
                      {expanded && (
                        <div className="model-vendor-models">
                          {models.map((item) => {
                            const logo = modelLogo(item.id, item.name);
                            return (
                              <button
                                key={item.id}
                                className={
                                  model === item.id
                                    ? "model-option chosen"
                                    : "model-option"
                                }
                                onClick={() => selectDefaultModel(item.id)}
                              >
                                <b className={logo ? "has-logo" : ""}>
                                  {logo ? <img src={logo} alt="" /> : item.mark}
                                </b>
                                <span>
                                  <strong>{item.name}</strong>
                                  <small>{item.note}</small>
                                </span>
                                {model === item.id && <em>✓</em>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })
              ) : (
                <div className="model-empty">
                  {(apiSource === "apilio"
                    ? apilioApiKey
                    : apiSource === "goapi"
                      ? goapiApiKey
                    : apiSource === "bfl"
                      ? bflApiKey
                      : apiKey
                  ).trim()
                    ? "正在读取模型列表…"
                    : "请先在设置中填写该来源的 API Key"}
                </div>
              )}
            </div>
          )}
        </div>
        <div className={showGenerationSettings ? "popover-anchor" : "mode-hidden"} data-floating-panel>
          <button
            aria-expanded={panel === "format"}
            className={panel === "format" ? "tool selected" : "tool"}
            onClick={() => setPanel(panel === "format" ? null : "format")}
          >
            {studioMode !== "image-upscale" && `${studioMode === "product-blend" || ratioName === "智能" ? "自动比例" : ratioName} · `}
            {selectedResolution} · {supportsMultipleImages(studioMode) ? count : 1} 张
            {studioMode !== "image-upscale" && quality === "high" && " · 高质量"}
          </button>
          {panel === "format" && (
            <div className="popover format-popover">
              {studioMode !== "image-upscale" && studioMode !== "product-blend" && <>
                <p>选择比例</p>
                <div className="ratio-grid">
                  {ratios.map((item) => (
                    <button
                      key={`${item.name}-${item.value}`}
                      className={ratioName === item.name ? "chosen" : ""}
                      onClick={() => {
                        setRatioName(item.name);
                        setSize(item.value);
                      }}
                    >
                      <i className={item.shape} />
                      <span>{item.name === "智能" ? "自动" : item.name}</span>
                    </button>
                  ))}
                </div>
                <div className="format-hint">自动比例跟随第一张参考图，无参考图时使用 1:1。</div>
              </>}
              <p>选择分辨率</p>
              <div className="segments resolution-segments">
                {availableResolutions(apiSource, studioMode === "image-upscale").map((value) => (
                  <button
                    key={value}
                    disabled={modelResolution ? value !== modelResolution : value === "4K" && isBflModel(model)}
                    title={
                      modelResolution && value !== modelResolution
                        ? `当前模型使用 ${modelResolution}`
                        : value === "4K" && isBflModel(model)
                        ? "BFL 官方 API 最高约 4MP，画室使用 2K 档"
                        : undefined
                    }
                    className={selectedResolution === value ? "chosen" : ""}
                    onClick={() => setResolution(value)}
                  >
                    {value === "自适应"
                      ? "自适应"
                      : value === "1K"
                        ? "标清 1K"
                        : value === "2K"
                          ? "高清 2K"
                          : "超清 4K"}
                  </button>
                ))}
              </div>
              <div className="compact-options">
                <div className={studioMode === "image-upscale" ? "mode-hidden" : ""}>
                  <p>生成质量</p>
                  <div className="segments quality-segments">
                    <button
                      className={quality === "medium" ? "chosen" : ""}
                      onClick={() => setQuality("medium")}
                    >
                      标准
                    </button>
                    <button
                      className={quality === "high" ? "chosen" : ""}
                      onClick={() => setQuality("high")}
                    >
                      高质量
                    </button>
                  </div>
                </div>
                <div className={!supportsMultipleImages(studioMode) ? "mode-hidden" : ""}>
                  <p>生成数量</p>
                  <div className="segments counts">
                    {[1, 2, 3, 4].map((value) => (
                      <button
                        key={value}
                        className={count === value ? "chosen" : ""}
                        onClick={() => setCount(value)}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className={studioMode !== "generate" ? "popover-anchor mode-hidden" : "popover-anchor"} data-floating-panel>
          <button
            className={
              panel === "mentions"
                ? "tool icon-tool selected"
                : "tool icon-tool"
            }
            aria-label="引用已上传图片"
            onClick={() => setPanel(panel === "mentions" ? null : "mentions")}
          >
            @
          </button>
          {panel === "mentions" && (
            <div className="popover mention-popover">
              <p>可引用的图片</p>
              {attachments.length ? (
                <div className="mention-grid">
                  {attachments.map((item, index) => (
                    <button
                      key={`${item.name}-${index}`}
                      onClick={() => insertReferenceMention(index)}
                    >
                      <img src={item.data} alt={item.name} />
                      <span>
                        <strong>@图{index + 1}</strong>
                        <small>{item.name}</small>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="mention-empty">
                  <div className="empty-stack">
                    <i>↑</i>
                    <i>↑</i>
                    <i>↑</i>
                  </div>
                  <strong>还没有上传图片</strong>
                  <small>上传参考图后，可在指令中通过 @ 精确引用</small>
                  <button onClick={() => fileInput.current?.click()}>
                    ＋ 上传图片
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <span className="tool-spacer" />
        {showGenerationPrice && estimatedUnitPrice !== undefined && (
          <span className="generation-estimate" title="按渠道公布的固定单价估算，以实际扣费为准">
            <span>¥{formatEstimate(estimatedUnitPrice)}/张 × {estimatedCount}</span>
            <span>{estimateModel?.estimatedPricingGroup ? "默认组" : ""}预计 ¥{formatEstimate(estimatedUnitPrice * estimatedCount)}</span>
          </span>
        )}
        {busy && (
          <button
            type="button"
            className="queue-count"
            aria-label="展开任务进度"
            onClick={() => {
              setActiveGenerations((current) => current.map((active) =>
                active.hidden ? { ...active, hidden: false } : active,
              ));
              window.requestAnimationFrame(() => {
                document.querySelector(".pending-entry")?.scrollIntoView({ block: "nearest" });
              });
            }}
          >
            {activeGenerations.length} 个任务
          </button>
        )}
        {studioMode === "text-edit" ? (
          <button
            className="send send-text-action"
            disabled={recognizingText || (textRegions.length > 0 && !hasTextEdits)}
            onClick={() => {
              if (hasTextEdits) void send();
              else if (textEditImage) void recognizeTextEditSource(textEditImage);
              else fileInput.current?.click();
            }}
          >
            {textEditAction}
          </button>
        ) : (
          <button
            className="send"
            disabled={(studioMode === "product-blend" && (!productBlendImage || !isValidProductBox(productBlendBox))) || (studioMode === "image-upscale" && !attachments[0])}
            aria-label={studioMode === "product-blend" ? "开始溶图" : studioMode === "image-upscale" ? "开始放大" : "开始生成"}
            onClick={() => void send()}
          >
            <span aria-hidden>↑</span>
          </button>
        )}
      </div>
      {(error || draftSaveError) && (
        <div className="inline-error" role="status">
          {error || "浏览器存储不可用，草稿可能未保存。"}
        </div>
      )}
      <input
        ref={fileInput}
        hidden
        multiple={studioMode === "generate"}
        accept="image/png,image/jpeg,image/webp"
        type="file"
        onChange={chooseFiles}
      />
    </div>
  );

  return (
    <main className={sidebarOpen ? "app-shell" : "app-shell sidebar-closed"}>
      <aside className="sidebar">
        <div className="side-head">
          <div className="brand-lockup">
            <span className="brand-mark">
              <img src="/xie-studio-logo.png" alt="" />
            </span>
            <strong>谢师傅工作室</strong>
          </div>
          <button className="side-collapse" aria-label="收起侧边栏" onClick={() => setSidebarOpen(false)}>◧</button>
        </div>
        <button className="new-chat" onClick={newChat}>
          <b>✎</b>新对话
        </button>
        <div className="recent-heading">
          <p className="recent-label">最近</p>
          {turns.some((turn) => !turn.favorite) && (
            <button onClick={() => setClearConfirm(true)}>清空</button>
          )}
        </div>
        <div className="history-filter">
          <input
            type="search"
            aria-label="搜索历史"
            placeholder="搜索提示词或模型"
            value={historyQuery}
            onChange={(event) => setHistoryQuery(event.target.value)}
          />
          <button type="button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>收藏</button>
        </div>
        <nav aria-label="最近记录" onScroll={() => setRecentMenu(null)}>
          {turns.length > 0 && !latestTurns.length && <p className="recent-empty">没有匹配的记录</p>}
          {latestTurns.map((turn, index) => (
            <div className="recent-item" key={turn.id}>
              <button
                className="recent-main"
                title={turn.prompt}
                onClick={() => {
                  setPrompt(turn.prompt);
                  document
                    .getElementById(`turn-${turn.id}`)
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                {turn.images[0] ? (
                  <img src={turn.images[0].replace(/^\/generated\//, "/api/image-preview/")} alt="" loading={index < 4 ? "eager" : "lazy"} decoding="async" />
                ) : (
                  <i>✦</i>
                )}
                <span className="recent-copy">
                  <span className="recent-prompt">{turn.prompt}</span>
                  <small>{recentTimeFormat.format(turn.createdAt)} · {turn.images.length} 张</small>
                </span>
                {turn.favorite && <small className="recent-star" aria-label="已收藏">★</small>}
              </button>
              <div className="recent-menu-anchor" data-recent-menu>
                <button
                  className="recent-more"
                  aria-label="记录操作"
                  onClick={(event) => {
                    const anchor = event.currentTarget.getBoundingClientRect();
                    setRecentMenu(recentMenu?.id === turn.id ? null : {
                      id: turn.id,
                      top: Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - 110)),
                      right: window.innerWidth - anchor.right,
                    });
                  }}
                >
                  •••
                </button>
                {recentMenu?.id === turn.id && (
                  <div className="recent-menu" style={{ top: recentMenu.top, right: recentMenu.right }}>
                    <button onClick={() => reuseTurnParams(turn)}>
                      载入参数到输入框
                    </button>
                    <button onClick={() => { toggleFavorite(turn.id); setRecentMenu(null); }}>
                      {turn.favorite ? "取消收藏" : "收藏该批次"}
                    </button>
                    <button onClick={() => deleteTurn(turn.id)}>
                      删除该批次结果
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </nav>
        <button
          className="settings-button"
          data-floating-panel
          onClick={() => {
            if (panel !== "settings") setSettingsSource(apiSource);
            setPanel(panel === "settings" ? null : "settings");
          }}
        >
          ⚙ 设置
        </button>
        {panel === "settings" && (
          <div className="settings-popover" data-floating-panel>
            <div>
              <strong>模型 API 设置</strong>
              <button onClick={() => setPanel(null)}>×</button>
            </div>
            <div
              className="api-source-switch"
              role="group"
              aria-label="API 来源"
            >
              <button
                className={settingsSource === "cherryin" ? "chosen" : ""}
                onClick={() => selectApiSource("cherryin")}
              >
                <b>CherryIN</b>
                <small>聚合模型</small>
              </button>
              <button
                className={settingsSource === "bfl" ? "chosen" : ""}
                onClick={() => selectApiSource("bfl")}
              >
                <b>Black Forest</b>
                <small>FLUX 官方</small>
              </button>
              <button
                className={settingsSource === "apilio" ? "chosen" : ""}
                onClick={() => selectApiSource("apilio")}
              >
                <b>Apilio</b>
                <small>聚合模型</small>
              </button>
              <button
                className={settingsSource === "goapi" ? "chosen" : ""}
                onClick={() => selectApiSource("goapi")}
              >
                <b>GoAPI</b>
                <small>GPT Image</small>
              </button>
            </div>
            {settingsSource === "cherryin" ? (
              <>
                <label>
                  CherryIN API Key
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => saveKey(e.target.value)}
                    placeholder="sk-••••••••"
                  />
                </label>
                <BalanceLink
                  label="CherryIN 账户余额"
                  onClick={() => openProviderBalance("cherryin")}
                />
              </>
            ) : settingsSource === "bfl" ? (
              <>
                <label>
                  Black Forest Labs API Key
                  <input
                    type="password"
                    value={bflApiKey}
                    onChange={(e) => saveBflKey(e.target.value)}
                    placeholder="BFL API Key"
                  />
                </label>
                <BalanceLink
                  label="Black Forest Credits"
                  onClick={() => openProviderBalance("bfl")}
                />
              </>
            ) : settingsSource === "apilio" ? (
              <>
                <label>
                  Apilio API Key
                  <input
                    type="password"
                    value={apilioApiKey}
                    onChange={(e) => saveApilioKey(e.target.value)}
                    placeholder="sk-••••••••"
                  />
                </label>
                <BalanceLink
                  label="Apilio 钱包余额"
                  onClick={() => openProviderBalance("apilio")}
                />
              </>
            ) : (
              <>
                <label>
                  GoAPI Key
                  <input
                    type="password"
                    value={goapiApiKey}
                    onChange={(e) => saveGoapiKey(e.target.value)}
                    placeholder="GoAPI Key"
                  />
                </label>
                <BalanceLink
                  label="GoAPI 账户余额"
                  onClick={() => openProviderBalance("goapi")}
                />
              </>
            )}
            <hr className="settings-extra-divider" />
            <div className="notify-toggle-row">
              <label>
                <input
                  type="checkbox"
                  checked={notifyOnComplete}
                  onChange={(event) => toggleNotifyOnComplete(event.target.checked)}
                />
                <span>后台出图完成时系统通知与提示音</span>
              </label>
            </div>
            <hr className="settings-extra-divider" />
            <StorageCleanupSection />
          </div>
        )}
      </aside>
      {!sidebarOpen && (
        <button className="open-sidebar" onClick={() => setSidebarOpen(true)}>
          ☰
        </button>
      )}
      <section className="stage">
        {turns.length || busy ? (
          <div className="conversation">
            {conversationEntries.map((entry) => {
              if ("active" in entry) {
                const { job, images, issue } = entry.active;
                const count = job.count || 1;
                return (
                  <article className="generation-entry pending-entry" key={job.queueId}>
                    <GenerationHeader
                      turn={job}
                      onReferenceClick={(references) =>
                        setReferencePreview({ references, index: 0 })
                      }
                    />
                    <div className="pending-grid">
                      {Array.from({ length: count }, (_, index) => {
                        const image = images[index];
                        return image ? (
                          <GeneratedResult
                            key={image}
                            src={image}
                            alt={`已完成结果 ${index + 1}`}
                            downloadName={`cherryin-${job.submittedAt || 0}-${index + 1}.png`}
                            prompt={job.prompt}
                            createdAt={job.submittedAt}
                            imageIndex={index}
                            totalImages={count}
                            statusLabel={`${index + 1} / ${count} 已完成`}
                            onOpen={() => setPreview({ turnId: job.queueId, index })}
                            onUseReference={() => useResultAsReference(image, index)}
                            onHandoff={(mode) => handoffResultToMode(image, index, mode)}
                          />
                        ) : (
                          <div key={index}>
                            <b>{images.length} / {count} · {issue ? "待查询" : "生成中"}</b>
                            <i />
                          </div>
                        );
                      })}
                    </div>
                    {issue && <div role="status" className="failed-state"><span>{issue}</span></div>}
                    <div className="result-actions">
                      <button onClick={() => editSubmittedJob(job)}>重新编辑</button>
                      {issue && (
                        <button onClick={() => void copyDiagnostics({ ...job, jobId: job.queueId, createdAt: job.submittedAt, error: issue })}>
                          {diagnosticCopied === job.queueId ? "已复制" : "复制诊断信息"}
                        </button>
                      )}
                      {issue && (
                        <button onClick={() => {
                          const saved = activeJobsRef.current.get(job.queueId);
                          if (saved) void runJob(saved, true);
                        }}>继续查询</button>
                      )}
                      <button onClick={() => setActiveGenerations((current) =>
                        current.map((active) => active.job.queueId === job.queueId
                          ? { ...active, hidden: true }
                          : active),
                      )}>
                        隐藏进度（后台继续）
                      </button>
                    </div>
                  </article>
                );
              }
              const { turn } = entry;
              return <article
                className="generation-entry"
                id={`turn-${turn.id}`}
                key={turn.id}
              >
                <GenerationHeader
                  turn={turn}
                  onReferenceClick={(references) =>
                    setReferencePreview({ references, index: 0 })
                  }
                />
                {turn.status === "failed" || turn.status === "cancelled" || (turn.status === "unconfirmed" && !turn.images.length) ? (
                  <div
                    className={
                      turn.status === "cancelled"
                        ? "failed-state cancelled-state"
                        : "failed-state"
                    }
                  >
                    <strong>
                      {turn.status === "cancelled" ? "已取消" : turn.status === "unconfirmed" ? "结果待确认" : "生成失败"}
                    </strong>
                    {turn.error && <span>{turn.error}</span>}
                  </div>
                ) : (
                  <div className="result-grid">
                    {turn.images.map((image, index) => (
                      <GeneratedResult
                        key={index}
                        src={image}
                        alt={`生成结果 ${index + 1}`}
                        downloadName={`cherryin-${turn.createdAt}-${index + 1}.png`}
                        prompt={turn.prompt}
                        createdAt={turn.createdAt}
                        imageIndex={index}
                        totalImages={turn.images.length}
                        onOpen={() => setPreview({ turnId: turn.id, index })}
                        priority={priorityTurnIds.has(turn.id)}
                        compared={comparison.some((item) => item.turnId === turn.id && item.index === index)}
                        onCompare={() => toggleComparison(turn.id, index)}
                        onUseReference={() => useResultAsReference(image, index)}
                        onHandoff={(mode) => handoffResultToMode(image, index, mode)}
                      />
                    ))}
                  </div>
                )}
                {turn.images.length > 0 && turn.error && (
                  <div className="failed-state">
                    <span>{turn.error}</span>
                  </div>
                )}
                <div className="result-actions">
                  <button
                    onClick={() => {
                      if (turn.mode === "text-edit" && turn.textEdit) {
                        const sourceImage = turn.images[0]
                          ? { name: `继续修改-${turn.textEdit.sourceImage.name}`, data: turn.images[0] }
                          : turn.textEdit.sourceImage;
                        setStudioMode("text-edit");
                        setTextEditImage(sourceImage);
                        setTextEditWorkspaceExpanded(true);
                        setTextRegions(turn.textEdit.regions.map((region) => ({
                          ...region,
                          text: region.replacement.trim() || region.text,
                          replacement: "",
                        })));
                        setActiveTextRegion(turn.textEdit.regions[0]?.id || null);
                        setError("");
                        window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
                        return;
                      }
                      if (turn.mode === "product-blend" && turn.productBlend) {
                        const sourceImage = turn.images[0]
                          ? { name: `继续溶图-${turn.productBlend.sourceImage.name}`, data: turn.images[0] }
                          : turn.productBlend.sourceImage;
                        setStudioMode("product-blend");
                        setProductBlendImage(sourceImage);
                        setProductBlendBox(turn.productBlend.productBox);
                        setProductBlendPrompt(turn.productBlend.additionalPrompt);
                        setProductBlendWorkspaceExpanded(true);
                        setError("");
                        window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
                        return;
                      }
                      if (turn.mode === "image-upscale") {
                        const sourceImage = turn.images[0]
                          ? { name: `继续放大-${turn.attachments?.[0]?.name || "图片"}`, data: turn.images[0] }
                          : turn.attachments?.[0];
                        setStudioMode("image-upscale");
                        setAttachments(sourceImage ? [sourceImage] : []);
                        setRatioName("智能");
                        setResolution(turn.resolution === "4K" ? "4K" : "2K");
                        setError("");
                        window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
                        return;
                      }
                      setPrompt(turn.prompt);
                      setAttachments(turn.attachments || []);
                      promptInput.current?.focus();
                    }}
                  >
                    {turn.mode === "text-edit" ? "继续改字" : turn.mode === "product-blend" ? "继续溶图" : turn.mode === "image-upscale" ? "继续放大" : "重新编辑"}
                  </button>
                  <button aria-pressed={Boolean(turn.favorite)} onClick={() => toggleFavorite(turn.id)}>
                    {turn.favorite ? "已收藏" : "收藏"}
                  </button>
                  <button onClick={() => void send(turn)}>再次生成</button>
                  {missingImageCount(turn) > 0 && (
                    <button
                      disabled={activeGenerations.some(({ job }) => job.supplementFor === turn.id)}
                      onClick={() => void supplementImages(turn)}
                    >
                      补生成 {missingImageCount(turn)} 张
                    </button>
                  )}
                  {turn.error && (
                    <button onClick={() => void copyDiagnostics({ ...turn, jobId: turn.id })}>
                      {diagnosticCopied === turn.id ? "已复制" : "复制诊断信息"}
                    </button>
                  )}
                  {turn.images.length > 0 && (
                    <button
                      onClick={() => downloadImageBatch(turn.images, turn.createdAt, undefined, turn.prompt)}
                    >
                      全部下载
                    </button>
                  )}
                  <div className="result-menu-anchor" data-result-menu>
                    <button
                      onClick={() =>
                        setActionMenu(actionMenu === turn.id ? null : turn.id)
                      }
                    >
                      •••
                    </button>
                    {actionMenu === turn.id && (
                      <div className="result-menu">
                        <button onClick={() => deleteTurn(turn.id)}>
                          <span>♙</span> 删除该批次结果
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>;
            })}
            <div className="conversation-end" ref={conversationEnd} />
          </div>
        ) : (
          <div className="empty-state">
            <h1>你好，想创作什么？</h1>
            {composer}
          </div>
        )}
        {(turns.length > 0 || busy) && (
          <div className="bottom-composer">{composer}</div>
        )}
      </section>
      {comparisonImages.length > 0 && (
        <div className="comparison-dock" role="region" aria-label="对比选图">
          {comparisonImages.length === 2
            ? <button onClick={() => setComparisonOpen(true)}>查看对比（2 张）</button>
            : <span role="status">已选 1 张，再选一张即可对比</span>}
          <button aria-label="清除对比选择" onClick={() => setComparison([])}>×</button>
        </div>
      )}
      <ImageComparisonDialog
        open={comparisonOpen && comparisonImages.length === 2}
        items={comparisonImages.map(({ turn, index, src }) => ({
          key: `${turn.id}-${index}`,
          src,
          label: `${recentTimeFormat.format(turn.createdAt)} · 第 ${index + 1} 张`,
          prompt: turn.prompt,
        }))}
        onClose={() => setComparisonOpen(false)}
      />
      {preview && previewTurn && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setPreview(null)}
        >
          <div className="lightbox-bar">
            <span>
              {preview.index + 1} / {previewTurn.images.length}
            </span>
            <a
              href={previewTurn.images[preview.index]}
              download={`cherryin-${previewTurn.createdAt}-${preview.index + 1}.png`}
              onClick={(event) => event.stopPropagation()}
            >
              下载
            </a>
            <button className="lightbox-reference" onClick={(event) => {
              event.stopPropagation();
              useResultAsReference(previewTurn.images[preview.index], preview.index);
            }}>用作参考</button>
            <button aria-label="关闭预览" onClick={() => setPreview(null)}>
              ×
            </button>
          </div>
          {previewTurn.images.length > 1 && (
            <button
              className="lightbox-arrow previous"
              aria-label="上一张"
              onClick={(event) => {
                event.stopPropagation();
                setPreview({
                  ...preview,
                  index:
                    (preview.index - 1 + previewTurn.images.length) %
                    previewTurn.images.length,
                });
              }}
            >
              ‹
            </button>
          )}
          <img
            src={previewTurn.images[preview.index]}
            alt={`放大预览 ${preview.index + 1}`}
            onClick={(event) => event.stopPropagation()}
          />
          {previewTurn.images.length > 1 && (
            <button
              className="lightbox-arrow next"
              aria-label="下一张"
              onClick={(event) => {
                event.stopPropagation();
                setPreview({
                  ...preview,
                  index: (preview.index + 1) % previewTurn.images.length,
                });
              }}
            >
              ›
            </button>
          )}
        </div>
      )}
      {referencePreview && (
        <div
          className="image-lightbox reference-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="参考图预览"
          onClick={() => setReferencePreview(null)}
        >
          <div className="lightbox-bar">
            <span>
              参考图 {referencePreview.index + 1} /{" "}
              {referencePreview.references.length}
            </span>
            <button
              aria-label="关闭预览"
              onClick={() => setReferencePreview(null)}
            >
              ×
            </button>
          </div>
          {referencePreview.references.length > 1 && (
            <button
              className="lightbox-arrow previous"
              aria-label="上一张参考图"
              onClick={(event) => {
                event.stopPropagation();
                setReferencePreview({
                  ...referencePreview,
                  index:
                    (referencePreview.index -
                      1 +
                      referencePreview.references.length) %
                    referencePreview.references.length,
                });
              }}
            >
              ‹
            </button>
          )}
          <img
            src={referencePreview.references[referencePreview.index].data}
            alt={referencePreview.references[referencePreview.index].name}
            onClick={(event) => event.stopPropagation()}
          />
          {referencePreview.references.length > 1 && (
            <button
              className="lightbox-arrow next"
              aria-label="下一张参考图"
              onClick={(event) => {
                event.stopPropagation();
                setReferencePreview({
                  ...referencePreview,
                  index:
                    (referencePreview.index + 1) %
                    referencePreview.references.length,
                });
              }}
            >
              ›
            </button>
          )}
        </div>
      )}
      {clearConfirm && (
        <div
          className="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认清空记录"
          onClick={() => setClearConfirm(false)}
        >
          <div
            className="confirm-dialog"
            onClick={(event) => event.stopPropagation()}
          >
            <strong>清空未收藏的记录？</strong>
            <p>收藏的批次会保留。清空的记录无法撤销。</p>
            <div>
              <button onClick={() => setClearConfirm(false)}>取消</button>
              <button className="danger" onClick={clearHistory}>
                确认清空
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function BalanceLink({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <div className="balance-card">
      <span>{label}</span>
      <strong>前往官网查看</strong>
      <button onClick={onClick}>查看余额 ↗</button>
    </div>
  );
}

function GenerationHeader({
  turn,
  onReferenceClick,
}: {
  turn: Pick<
    Turn,
    | "prompt"
    | "modelId"
    | "modelName"
    | "ratioName"
    | "resolution"
    | "attachments"
    | "apiSource"
    | "generationDurationMs"
    | "queueWaitMs"
    | "mode"
  > & { createdAt?: number };
  onReferenceClick?: (references: Attachment[]) => void;
}) {
  const references = persistentTextEditReferences(turn.attachments || []);
  const source = turn.apiSource || sourceForModel(turn.modelId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!detailsOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!detailsRef.current?.contains(event.target as Node))
        setDetailsOpen(false);
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDetailsOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [detailsOpen]);
  return (
    <div className="generation-header">
      {!!references.length && (
        <div
          className="generation-thumbnails"
          role="button"
          tabIndex={0}
          aria-label={`放大查看 ${references.length} 张参考图`}
          onClick={() => onReferenceClick?.(references)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ")
              onReferenceClick?.(references);
          }}
        >
          {references.slice(0, 3).map((item, index) => (
            <img
              key={`${item.name}-${index}`}
              src={item.data.replace(/^\/generated\//, "/api/image-preview/")}
              alt={item.name}
              loading="lazy"
              decoding="async"
            />
          ))}
          <span>“</span>
        </div>
      )}
      <div className="generation-description">
        <strong>{turn.mode === "image-upscale" ? "图片放大" : turn.prompt}</strong>
        <span>
          {turn.modelName || "图片模型"}
          <i /> {turn.ratioName || "智能比例"}
          <i /> {turn.resolution || "2K"}
          {turn.createdAt && (
            <span className="details-anchor" ref={detailsRef}>
              <i />
              <button onClick={() => setDetailsOpen((open) => !open)}>
                详细信息 ⓘ
              </button>
              {detailsOpen && (
                <div className="generation-details">
                  <span>提交时间</span>
                  <strong>{formatGenerationTime(turn.createdAt)}</strong>
                  {Boolean(turn.queueWaitMs) && (
                    <>
                      <span>排队等待</span>
                      <strong>
                        {formatGenerationDuration(turn.queueWaitMs)}
                      </strong>
                    </>
                  )}
                  <span>生成用时</span>
                  <strong>
                    {formatGenerationDuration(turn.generationDurationMs)}
                  </strong>
                </div>
              )}
            </span>
          )}
          <span className={`api-source-badge ${source}`}>
            {source === "bfl"
              ? "Black Forest"
              : source === "apilio"
                ? "Apilio"
                : source === "goapi"
                  ? "GoAPI"
                  : "CherryIN"}
          </span>
        </span>
      </div>
    </div>
  );
}

function formatGenerationTime(timestamp: number) {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatGenerationDuration(duration?: number) {
  if (duration === undefined) return "未记录";
  const totalSeconds = Math.max(1, Math.round(duration / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function formatEstimate(price: number) {
  return Number(price.toFixed(5)).toString();
}

function mergeHistory(...groups: Turn[][]) {
  const combined = new Map<string, Turn>();
  for (const turn of groups.flat()) {
    const existing = combined.get(turn.id);
    if (!existing || existing.images.length <= turn.images.length) combined.set(turn.id, turn);
  }
  return [...combined.values()].sort((first, second) => first.createdAt - second.createdAt);
}

function persistHistory(items: Turn[]) {
  const visible = retainStudioHistory(items);
  let storable = visible.map((turn) => ({
    ...turn,
    attachments: (turn.attachments || []).filter((item) =>
      item.data.startsWith("/generated/"),
    ),
    textEdit: turn.textEdit?.sourceImage.data.startsWith("/generated/")
      ? turn.textEdit
      : undefined,
    productBlend: turn.productBlend?.sourceImage.data.startsWith("/generated/")
      ? turn.productBlend
      : undefined,
  }));
  void persistServerHistory(storable);
  while (storable.length) {
    try {
      localStorage.setItem("dialogue-studio-history", JSON.stringify(storable));
      return visible;
    } catch {
      storable = storable.slice(1);
    }
  }
  try {
    localStorage.removeItem("dialogue-studio-history");
  } catch {}
  return visible;
}

let historySave = Promise.resolve();

function persistServerHistory(items: Turn[]) {
  historySave = historySave.then(async () => {
    try {
      await fetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
    } catch {}
  });
}

function persistWork([pending, ...queued]: GenerationJob[]) {
  if (!pending && !queued.length) return clearSavedWork();
  try {
    localStorage.setItem(
      "dialogue-studio-work",
      JSON.stringify({
        pending: pending ? lightweightSavedJob(pending) : undefined,
        queued: queued.map(lightweightSavedJob),
      }),
    );
  } catch {
    // Keep at least the server job IDs and lightweight metadata when Safari's
    // storage is nearly full, so a refresh can continue polling the jobs.
    try {
      const minimal = (job: GenerationJob): SavedGenerationJob => ({
        ...lightweightSavedJob(job),
        attachments: [],
        referencesOmitted: Boolean(
          job.referencesOmitted || job.attachments?.length,
        ),
      });
      localStorage.setItem(
        "dialogue-studio-work",
        JSON.stringify({
          pending: pending ? minimal(pending) : undefined,
          queued: queued.map(minimal),
        }),
      );
    } catch {}
  }
}

function clearSavedWork() {
  try {
    localStorage.removeItem("dialogue-studio-work");
  } catch {}
}

class JobSubmissionRejected extends Error {}

async function createServerJob(job: GenerationJob) {
  const response = await fetch("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobId: job.queueId,
      apiKey: job.apiKey,
      apiSource: job.apiSource,
      prompt: job.prompt,
      model: job.modelId,
      size: job.size,
      adaptiveResolution:
        job.apiSource === "apilio" && job.resolution === "自适应",
      quality: job.quality,
      count: job.count,
      references: job.attachments,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    const message = data?.error || "无法创建生成任务。";
    if (response.status === 400) throw new JobSubmissionRejected(message);
    throw new Error(message);
  }
}

async function resumeServerJob(queueId: string, apiKey: string) {
  const response = await fetch(`/api/jobs/${encodeURIComponent(queueId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error || "无法继续查询原任务。");
  }
}

async function waitForServerJob(
  queueId: string,
  onProgress: (images: string[], references?: unknown[]) => void,
) {
  const result = await waitForJobStatus({
    read: async (): Promise<JobStatusSnapshot> => {
      const response = await fetch(`/api/jobs/${encodeURIComponent(queueId)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
      if (response.status === 404) return { status: "missing" };
      const data = (await response.json()) as JobStatusSnapshot;
      if (!response.ok) throw new Error(data.error || "无法读取任务状态");
      return data;
    },
    sleep: () => new Promise((resolve) => window.setTimeout(resolve, 1200)),
    onProgress,
    tolerateMissingReads: 3,
    transientRetryLimit: 8,
  });
  return { ...result, references: result.references as Attachment[] | undefined };
}
