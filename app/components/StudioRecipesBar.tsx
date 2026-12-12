"use client";

import { useState } from "react";
import type { StudioRecipe } from "../../lib/studio-recipes";

export default function StudioRecipesBar({
  recipes,
  canSave,
  onApply,
  onSave,
  onDelete,
}: {
  recipes: StudioRecipe[];
  canSave: boolean;
  onApply: (recipe: StudioRecipe) => void;
  onSave: (name: string) => void;
  onDelete: (id: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed);
    setName("");
    setCreating(false);
  };

  const isEmpty = recipes.length === 0 && !creating;

  return (
    <div
      className={isEmpty ? "recipes-bar recipes-bar-minimal" : "recipes-bar"}
      aria-label="常用配方"
    >
      {!isEmpty && <span className="recipes-bar-label">配方</span>}
      <div className="recipes-list">
        {recipes.map((recipe) => (
          <span key={recipe.id} className="recipe-chip">
            <button
              type="button"
              className="recipe-chip-apply"
              onClick={() => onApply(recipe)}
              title={`${recipe.prompt.slice(0, 80)}${recipe.attachments?.length ? `（含 ${recipe.attachments.length} 张参考图）` : ""}`}
            >
              {recipe.name}
              {recipe.attachments && recipe.attachments.length > 0 && (
                <small>{recipe.attachments.length}图</small>
              )}
            </button>
            <button
              type="button"
              className="recipe-chip-delete"
              aria-label={`删除配方 ${recipe.name}`}
              onClick={() => onDelete(recipe.id)}
            >
              ×
            </button>
          </span>
        ))}
        {creating ? (
          <span className="recipe-create-form">
            <input
              type="text"
              value={name}
              maxLength={32}
              autoFocus
              placeholder="输入配方名，如：居测C2白棚"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                } else if (event.key === "Escape") {
                  setCreating(false);
                  setName("");
                }
              }}
            />
            <button type="button" className="recipe-confirm-btn" onClick={submit} disabled={!name.trim()}>
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                setCreating(false);
                setName("");
              }}
            >
              取消
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="recipe-add-btn"
            disabled={!canSave}
            onClick={() => setCreating(true)}
            title={canSave ? "将当前提示词、参考图与模型参数保存为常用配方" : "先输入提示词或上传参考图即可存为常用配方"}
          >
            + 存为配方
          </button>
        )}
      </div>
    </div>
  );
}
