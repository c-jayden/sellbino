'use client';

import React from 'react';
import { ArrowLeft, Loader2, Save } from 'lucide-react';
import { ModelProfile } from '@/hooks/useHarnessSession';
import { GlassStepperInput } from './GlassStepperInput';
import { PasswordInput } from '../ui/PasswordInput';

export interface ModelEditorState {
  isNew: boolean;
  profile: ModelProfile;
  apiKeyInput: string;
}

interface ModelEditorFormProps {
  editor: ModelEditorState;
  saving: boolean;
  statusMsg: { type: 'ok' | 'err'; text: string } | null;
  onChangeEditor: React.Dispatch<React.SetStateAction<ModelEditorState | null>>;
  onBack: () => void;
  onSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => void;
}

/** 设置弹窗右侧：新增 / 编辑模型表单子视图 */
export function ModelEditorForm({
  editor,
  saving,
  statusMsg,
  onChangeEditor,
  onBack,
  onSubmit,
}: ModelEditorFormProps) {
  return (
    <form noValidate onSubmit={onSubmit} className="flex-1 min-w-0 flex flex-col">
      <div className="px-4 sm:px-6 py-3.5 hairline-b flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回列表</span>
          </button>
          <span className="text-[var(--sb-text-subtle)]">/</span>
          <span className="text-xs font-semibold text-[var(--sb-text)] truncate">
            {editor.isNew
              ? '新增模型'
              : `编辑模型 · ${editor.profile.label || editor.profile.modelName}`}
          </span>
        </div>
      </div>

      <div className="flex-1 p-4 sm:p-6 space-y-4 overflow-y-auto text-xs">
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
            className="rounded-xl px-3.5 py-2.5 text-xs"
          >
            {statusMsg.text}
          </div>
        )}

        {editor.profile.mode === 'demo' ? (
          <div
            style={{
              background: 'var(--sb-card-bg)',
              border: '0.5px solid var(--sb-card-border)',
            }}
            className="rounded-xl px-4 py-3 text-[11px] text-[var(--sb-text-muted)]"
          >
            内置确定性 Demo Harness（免 API Key 演示全部交互与工具流程），仅支持调整下方步数与 Token 阈值。
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1.5">
                  显示名称
                </label>
                <input
                  type="text"
                  value={editor.profile.label}
                  placeholder="如 DeepSeek V3 / GPT-4o"
                  onChange={(e) =>
                    onChangeEditor((prev) =>
                      prev
                        ? { ...prev, profile: { ...prev.profile, label: e.target.value } }
                        : null
                    )
                  }
                  className="w-full rounded-xl hairline-input px-3 py-2 text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1.5">
                  Model ID <span style={{ color: 'var(--sb-danger)' }}>*</span>
                </label>
                <input
                  type="text"
                  value={editor.profile.modelName}
                  placeholder="如 gpt-4o-mini / deepseek-chat"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) =>
                    onChangeEditor((prev) =>
                      prev
                        ? { ...prev, profile: { ...prev.profile, modelName: e.target.value } }
                        : null
                    )
                  }
                  onBlur={(e) => {
                    const val = e.target.value.trim();
                    if (val && !editor.profile.label.trim()) {
                      onChangeEditor((prev) =>
                        prev
                          ? {
                              ...prev,
                              profile: { ...prev.profile, modelName: val, label: val },
                            }
                          : null
                      );
                    }
                  }}
                  className="w-full rounded-xl hairline-input px-3 py-2 font-mono text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] text-[var(--sb-text-muted)]">
                  Base URL <span style={{ color: 'var(--sb-danger)' }}>*</span>
                </label>
                <div className="flex gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeEditor((prev) =>
                        prev
                          ? {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                label: prev.profile.label || 'OpenAI GPT',
                                baseUrl: 'https://api.openai.com/v1',
                                modelName: 'gpt-4o-mini',
                              },
                            }
                          : null
                      )
                    }
                    style={{ color: 'var(--sb-accent)' }}
                    className="hover:underline cursor-pointer"
                  >
                    填入 OpenAI
                  </button>
                  <span className="text-[var(--sb-text-subtle)]">/</span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeEditor((prev) =>
                        prev
                          ? {
                              ...prev,
                              profile: {
                                ...prev.profile,
                                label: prev.profile.label || 'DeepSeek',
                                baseUrl: 'https://api.deepseek.com/v1',
                                modelName: 'deepseek-chat',
                              },
                            }
                          : null
                      )
                    }
                    style={{ color: 'var(--sb-accent)' }}
                    className="hover:underline cursor-pointer"
                  >
                    填入 DeepSeek
                  </button>
                </div>
              </div>
              <input
                type="text"
                value={editor.profile.baseUrl}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) =>
                  onChangeEditor((prev) =>
                    prev
                      ? { ...prev, profile: { ...prev.profile, baseUrl: e.target.value } }
                      : null
                  )
                }
                className="w-full rounded-xl hairline-input px-3 py-2 font-mono text-xs text-[var(--sb-text)] focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] text-[var(--sb-text-muted)]">API Key</label>
                {editor.profile.hasApiKey && (
                  <span
                    style={{ color: 'var(--sb-success)' }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium"
                  >
                    <span
                      style={{ background: 'var(--sb-success)' }}
                      className="w-1.5 h-1.5 rounded-full"
                    />
                    已安全保存
                  </span>
                )}
              </div>
              <PasswordInput
                autoComplete="off"
                placeholder={editor.profile.hasApiKey ? '已安全保存，留空保持不变' : 'sk-...'}
                value={editor.apiKeyInput}
                onChange={(e) =>
                  onChangeEditor((prev) =>
                    prev ? { ...prev, apiKeyInput: e.target.value } : null
                  )
                }
                className="w-full rounded-xl hairline-input px-3 py-2 font-mono text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
              />
            </div>
          </div>
        )}

        <div className="hairline-b" />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1.5">
              最大步数 (MaxSteps)
            </label>
            <GlassStepperInput
              value={editor.profile.maxSteps}
              min={1}
              max={15}
              step={1}
              onCommit={(val) =>
                onChangeEditor((prev) =>
                  prev ? { ...prev, profile: { ...prev.profile, maxSteps: val } } : null
                )
              }
            />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1.5">
              Token 熔断阈值
            </label>
            <GlassStepperInput
              value={editor.profile.tokenBudget}
              min={2000}
              max={200000}
              step={5000}
              onCommit={(val) =>
                onChangeEditor((prev) =>
                  prev ? { ...prev, profile: { ...prev.profile, tokenBudget: val } } : null
                )
              }
            />
          </div>
        </div>
      </div>

      <div
        style={{ borderTop: '0.5px solid var(--sb-divider)' }}
        className="px-4 sm:px-6 py-3 sm:py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3 shrink-0"
      >
        <span className="text-[11px] text-[var(--sb-text-subtle)] leading-relaxed">
          密钥采用 AES-256-GCM 加密保存于服务端，永不回传浏览器
        </span>
        <div className="flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="h-10 sm:h-auto px-4 sm:px-3.5 py-2 sm:py-1.5 rounded-xl glass-card glass-card-interactive text-[13px] sm:text-xs whitespace-nowrap text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer shrink-0"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving}
            style={{ background: 'var(--sb-accent)' }}
            className="h-10 sm:h-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 sm:py-1.5 rounded-xl text-[13px] sm:text-xs font-medium text-white whitespace-nowrap hover:opacity-90 disabled:opacity-40 transition cursor-pointer shrink-0"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Save className="w-3.5 h-3.5 shrink-0" />}
            <span>{editor.isNew ? '创建模型' : '保存更改'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
