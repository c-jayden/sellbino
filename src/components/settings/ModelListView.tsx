'use client';

import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { ModelProfile, ModelRegistryState } from '@/hooks/useHarnessSession';

interface ModelListViewProps {
  modelsState: ModelRegistryState;
  busyModelId: string | null;
  confirmDeleteId: string | null;
  statusMsg: { type: 'ok' | 'err'; text: string } | null;
  onCreateModel: () => void;
  onEditModel: (model: ModelProfile) => void;
  onRequestDelete: (modelId: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (model: ModelProfile) => void;
}

/** 设置弹窗右侧：模型配置列表子视图 */
export function ModelListView({
  modelsState,
  busyModelId,
  confirmDeleteId,
  statusMsg,
  onCreateModel,
  onEditModel,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: ModelListViewProps) {
  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="px-4 sm:px-8 py-4 sm:py-5 hairline-b flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h4 className="text-sm sm:text-[15px] font-semibold text-[var(--sb-text)]">模型配置</h4>
          <p className="text-[11px] sm:text-xs text-[var(--sb-text-subtle)] mt-0.5 sm:mt-1 line-clamp-2 sm:truncate">
            管理 OpenAI 兼容协议大模型与安全护栏，API Key 仅加密保存在服务端
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateModel}
          style={{ background: 'var(--sb-accent)' }}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 sm:px-4 rounded-xl text-xs font-medium text-white whitespace-nowrap hover:opacity-90 transition cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增模型</span>
        </button>
      </div>

      <div className="flex-1 px-4 sm:px-8 py-4 sm:py-6 overflow-y-auto space-y-3">
        {statusMsg && (
          <div
            style={
              statusMsg.type === 'ok'
                ? {
                    background: 'var(--sb-success-soft)',
                    border: '1px solid var(--sb-success-border)',
                    color: 'var(--sb-success)',
                  }
                : {
                    background: 'var(--sb-danger-soft)',
                    border: '1px solid var(--sb-danger-border)',
                    color: 'var(--sb-danger)',
                  }
            }
            className="rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2"
          >
            {statusMsg.type === 'ok' && <Check className="w-3.5 h-3.5 shrink-0" />}
            <span>{statusMsg.text}</span>
          </div>
        )}

        {modelsState.models.map((m) => {
          const canDelete = m.id !== 'demo-builtin' && modelsState.models.length > 1;
          const isConfirmingDel = confirmDeleteId === m.id;
          const isBusy = busyModelId === m.id;

          return (
            <div
              key={m.id}
              style={{
                background: 'var(--sb-card-bg)',
                border: '0.5px solid var(--sb-card-border)',
              }}
              className="rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-[var(--sb-text)] truncate">
                    {m.label || m.modelName}
                  </span>

                  {m.mode === 'demo' ? (
                    <span
                      style={{
                        background: 'var(--sb-pill-bg)',
                        color: 'var(--sb-text-muted)',
                      }}
                      className="px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0"
                    >
                      内置演示
                    </span>
                  ) : m.hasApiKey ? (
                    <span
                      style={{ background: 'var(--sb-success-soft)', color: 'var(--sb-success)' }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium shrink-0"
                    >
                      <span
                        style={{ background: 'var(--sb-success)' }}
                        className="w-1.5 h-1.5 rounded-full"
                      />
                      Key 已保存
                    </span>
                  ) : (
                    <span
                      style={{ background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }}
                      className="px-1.5 py-0.5 rounded-md text-[11px] font-medium shrink-0"
                    >
                      未填 Key
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap text-[11px] text-[var(--sb-text-subtle)] font-mono">
                  <span className="truncate max-w-[220px]">
                    {m.mode === 'demo' ? 'demo-harness' : m.modelName}
                  </span>
                  {m.mode === 'llm' && m.baseUrl && (
                    <>
                      <span>·</span>
                      <span className="truncate max-w-[260px]">{m.baseUrl}</span>
                    </>
                  )}
                  <span>·</span>
                  <span>MaxSteps {m.maxSteps}</span>
                  <span>·</span>
                  <span>{Math.round(m.tokenBudget / 1000)}k tokens</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onEditModel(m)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg glass-card glass-card-interactive text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] disabled:opacity-50 transition cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                  <span>编辑</span>
                </button>

                {canDelete &&
                  (isConfirmingDel ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onConfirmDelete(m)}
                        style={{ background: 'var(--sb-danger)' }}
                        className="px-2.5 py-1.5 rounded-lg text-white text-[11px] font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                      >
                        {isBusy ? '删除中...' : '确认删除'}
                      </button>
                      <button
                        type="button"
                        onClick={onCancelDelete}
                        className="px-2 py-1.5 rounded-lg text-[11px] text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onRequestDelete(m.id)}
                      style={{ color: 'var(--sb-danger)' }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] hover:bg-[var(--sb-danger-soft)] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>删除</span>
                    </button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
