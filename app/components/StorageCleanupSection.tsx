"use client";

import { useCallback, useEffect, useState } from "react";
import { formatBytes } from "../../lib/storage-cleanup";

type StorageStats = {
  totalFiles: number;
  totalBytes: number;
  protectedCount: number;
  reclaimableCount: number;
  reclaimableBytes: number;
  maxAgeDays: number;
};

export default function StorageCleanupSection() {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [notice, setNotice] = useState("");

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/storage-cleanup?days=30", { cache: "no-store" });
      if (response.ok) {
        setStats((await response.json()) as StorageStats);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const runCleanup = async () => {
    setCleaning(true);
    setNotice("");
    try {
      const response = await fetch("/api/storage-cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxAgeDays: 30 }),
      });
      if (response.ok) {
        const result = (await response.json()) as { deletedCount: number; freedBytes: number };
        setNotice(`已清理 ${result.deletedCount} 张，释放 ${formatBytes(result.freedBytes)}`);
        setConfirming(false);
        await loadStats();
      } else {
        setNotice("清理失败，请稍后重试");
      }
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="storage-cleanup-section">
      <div className="storage-cleanup-head">
        <strong>本地图片存储</strong>
        <button type="button" onClick={() => void loadStats()} disabled={loading}>
          刷新
        </button>
      </div>
      {loading || !stats ? (
        <p className="storage-cleanup-meta">统计中…</p>
      ) : (
        <>
          <p className="storage-cleanup-meta">
            已存 {stats.totalFiles} 张（{formatBytes(stats.totalBytes)}）· 收藏保护 {stats.protectedCount} 张
          </p>
          <p className="storage-cleanup-meta">
            {stats.maxAgeDays} 天前未收藏：{stats.reclaimableCount} 张（可释放 {formatBytes(stats.reclaimableBytes)}）
          </p>
          {stats.reclaimableCount > 0 && (
            <div className="storage-cleanup-actions">
              {confirming ? (
                <>
                  <button
                    type="button"
                    className="storage-danger-btn"
                    disabled={cleaning}
                    onClick={() => void runCleanup()}
                  >
                    {cleaning ? "清理中…" : `确认删除 ${stats.reclaimableCount} 张`}
                  </button>
                  <button type="button" disabled={cleaning} onClick={() => setConfirming(false)}>
                    取消
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirming(true)}>
                  清理 {stats.maxAgeDays} 天前未收藏旧图
                </button>
              )}
            </div>
          )}
        </>
      )}
      {notice && <p className="storage-cleanup-notice" role="status">{notice}</p>}
    </div>
  );
}
