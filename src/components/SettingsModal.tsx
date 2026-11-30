'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, Cpu, KeyRound, Radar, SlidersHorizontal, X } from 'lucide-react';
import {
  ModelProfile,
  ModelRegistrySavePayload,
  ModelRegistryState,
} from '@/hooks/useHarnessSession';
import { AmazonSettingsTab } from './AmazonSettingsTab';
import { ModelEditorForm, ModelEditorState } from './settings/ModelEditorForm';
import { ModelListView } from './settings/ModelListView';
import { PatrolSettingsTab } from './settings/PatrolSettingsTab';
import { StrategySettingsTab } from './settings/StrategySettingsTab';
import { UsageOverviewTab } from './settings/UsageOverviewTab';
import { Tooltip } from './Tooltip';

interface SettingsModalProps {
  open: boolean;
  isOwner?: boolean;
  registry: ModelRegistryState;
  onSaveRegistry: (payload: ModelRegistrySavePayload) => Promise<ModelRegistryState>;
  onOpenPatrolSession?: (sessionId: string) => void;
  onClose: () => void;
}

/**
 * 统一系统设置弹窗（Master-Detail 组合模式：左侧导航 + 右侧子视图）
 */
export function SettingsModal({
  open,
  isOwner = true,
  registry,
  onSaveRegistry,
  onOpenPatrolSession,
  onClose,
}: SettingsModalProps) {
  const [navSection, setNavSection] = useState<'model' | 'amazon' | 'patrol' | 'usage'>('model');
  const [modelsState, setModelsState] = useState<ModelRegistryState>(registry);
  const [editor, setEditor] = useState<ModelEditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [syncedState, setSyncedState] = useState<{ open: boolean; registry: ModelRegistryState }>({
    open: false,
    registry,
  });

  // 渲染期在弹窗重新打开或外部模型注册表更新时重置草稿态，替代 useEffect 同步 setState
  if (open && (!syncedState.open || syncedState.registry !== registry)) {
    setSyncedState({ open: true, registry });
    setModelsState(registry);
    setEditor(null);
    setConfirmDeleteId(null);
    setStatusMsg(null);
  } else if (!open && syncedState.open) {
    setSyncedState({ open: false, registry });
  }

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (editor) {
        setEditor(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, editor, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const toSavePayload = (
    state: ModelRegistryState,
    apiKeyOverrides: Record<string, string> = {}
  ): ModelRegistrySavePayload => ({
    defaultModelId: state.defaultModelId,
    models: state.models.map((m) => ({
      id: m.id,
      label: m.label,
      mode: m.mode,
      baseUrl: m.baseUrl,
      modelName: m.modelName,
      maxSteps: m.maxSteps,
      tokenBudget: m.tokenBudget,
      ...(apiKeyOverrides[m.id]?.trim() ? { apiKey: apiKeyOverrides[m.id].trim() } : {}),
    })),
  });

  const openCreateEditor = () => {
    setConfirmDeleteId(null);
    setStatusMsg(null);
    setEditor({
      isNew: true,
      profile: {
        id: `model-${Date.now()}`,
        label: '',
        mode: 'llm',
        baseUrl: 'https://api.openai.com/v1',
        modelName: 'gpt-4o-mini',
        hasApiKey: false,
        maxSteps: 6,
        tokenBudget: 60000,
      },
      apiKeyInput: '',
    });
  };

  const openEditEditor = (model: ModelProfile) => {
    setConfirmDeleteId(null);
    setStatusMsg(null);
    setEditor({
      isNew: false,
      profile: { ...model },
      apiKeyInput: '',
    });
  };

  const handleSaveEditor = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editor) return;

    const p = editor.profile;
    if (p.mode === 'llm') {
      if (!p.modelName.trim()) {
        setStatusMsg({ type: 'err', text: '请填写 Model ID' });
        return;
      }
      if (!p.baseUrl.trim()) {
        setStatusMsg({ type: 'err', text: '请填写 Base URL' });
        return;
      }
    }

    const normalizedProfile: ModelProfile = {
      ...p,
      label: (p.label.trim() || p.modelName.trim() || '未命名模型').slice(0, 40),
      modelName: p.modelName.trim(),
      baseUrl: p.baseUrl.trim(),
    };

    const nextModels = editor.isNew
      ? [...modelsState.models, normalizedProfile]
      : modelsState.models.map((m) => (m.id === normalizedProfile.id ? normalizedProfile : m));

    setSaving(true);
    setStatusMsg(null);
    try {
      const saved = await onSaveRegistry(
        toSavePayload(
          { defaultModelId: nextModels[0]?.id ?? modelsState.defaultModelId, models: nextModels },
          editor.apiKeyInput.trim() ? { [normalizedProfile.id]: editor.apiKeyInput.trim() } : {}
        )
      );
      setModelsState(saved);
      setEditor(null);
      setStatusMsg({
        type: 'ok',
        text: editor.isNew
          ? `已新增模型「${normalizedProfile.label}」`
          : `已保存模型「${normalizedProfile.label}」`,
      });
    } catch (err) {
      setStatusMsg({ type: 'err', text: err instanceof Error ? err.message : '保存模型失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteModel = async (model: ModelProfile) => {
    if (model.id === 'demo-builtin' || modelsState.models.length <= 1) return;
    setBusyModelId(model.id);
    setStatusMsg(null);
    try {
      const nextModels = modelsState.models.filter((m) => m.id !== model.id);
      const nextDefault =
        modelsState.defaultModelId === model.id ? nextModels[0].id : modelsState.defaultModelId;
      const saved = await onSaveRegistry(
        toSavePayload({ defaultModelId: nextDefault, models: nextModels })
      );
      setModelsState(saved);
      setConfirmDeleteId(null);
      setStatusMsg({ type: 'ok', text: `已删除模型「${model.label || model.modelName}」` });
    } catch (err) {
      setStatusMsg({ type: 'err', text: err instanceof Error ? err.message : '删除模型失败' });
    } finally {
      setBusyModelId(null);
    }
  };

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 bg-black/45 backdrop-blur-[6px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="sb-modal-surface w-full sm:w-[92vw] max-w-[1160px] h-[94dvh] sm:h-[84vh] md:min-h-[600px] sm:max-h-[860px] rounded-2xl overflow-hidden flex flex-col animate-sb-enter"
      >
        <div className="px-4 sm:px-7 py-3 sm:py-4 hairline-b flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-[var(--sb-text-muted)]" strokeWidth={1.75} />
            <h3 className="text-[15px] font-semibold text-[var(--sb-text)]">
              {isOwner ? '系统设置' : '运营策略设置'}
            </h3>
          </div>
          <Tooltip content="关闭">
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-2 rounded-xl inline-flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        {!isOwner ? (
          <div className="flex-1 min-w-0 overflow-y-auto">
            <StrategySettingsTab />
          </div>
        ) : (
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          <nav
            className="w-full md:w-56 lg:w-60 shrink-0 p-2 sm:p-3 md:p-4 grid grid-cols-4 md:flex md:flex-col gap-1 md:gap-1.5 md:overflow-y-auto hairline-b md:border-b-0 md:border-r md:border-[var(--sb-divider)]"
          >
            <button
              type="button"
              onClick={() => {
                setNavSection('model');
                setStatusMsg(null);
              }}
              style={navSection === 'model' ? { background: 'var(--sb-card-bg)', border: '1px solid var(--sb-card-border)' } : { border: '1px solid transparent' }}
              className={`md:w-full text-center md:text-left px-1.5 md:px-3.5 py-2 md:py-2.5 rounded-xl transition-colors flex flex-col md:flex-row items-center md:items-start justify-center md:justify-between gap-1 md:gap-2 cursor-pointer ${
                navSection === 'model'
                  ? 'text-[var(--sb-text)]'
                  : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
              }`}
            >
              <div className="flex flex-col md:flex-row items-center md:items-start gap-1 md:gap-2.5 min-w-0">
                <Cpu
                  className={`w-4 h-4 shrink-0 md:mt-0.5 ${
                    navSection === 'model' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-subtle)]'
                  }`}
                  strokeWidth={1.75}
                />
                <div className="min-w-0">
                  <div className="text-[11px] md:text-[13px] font-medium truncate">模型配置</div>
                  <div className="hidden md:block text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                    AI 模型与安全护栏
                  </div>
                </div>
              </div>
              <span className="hidden md:inline-block text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)] shrink-0 md:mt-0.5">
                {modelsState.models.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setNavSection('amazon');
                setEditor(null);
                setStatusMsg(null);
              }}
              style={
                navSection === 'amazon' ? { background: 'var(--sb-card-bg)', border: '1px solid var(--sb-card-border)' } : { border: '1px solid transparent' }
              }
              className={`md:w-full text-center md:text-left px-1.5 md:px-3.5 py-2 md:py-2.5 rounded-xl transition-colors flex flex-col md:flex-row items-center md:items-start justify-center md:justify-start gap-1 md:gap-2.5 cursor-pointer ${
                navSection === 'amazon'
                  ? 'text-[var(--sb-text)]'
                  : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
              }`}
            >
              <KeyRound
                className={`w-4 h-4 shrink-0 md:mt-0.5 ${
                  navSection === 'amazon' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-subtle)]'
                }`}
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <div className="text-[11px] md:text-[13px] font-medium truncate">亚马逊</div>
                <div className="hidden md:block text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                  SP-API 与广告授权
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setNavSection('patrol');
                setEditor(null);
                setStatusMsg(null);
              }}
              style={
                navSection === 'patrol' ? { background: 'var(--sb-card-bg)', border: '1px solid var(--sb-card-border)' } : { border: '1px solid transparent' }
              }
              className={`md:w-full text-center md:text-left px-1.5 md:px-3.5 py-2 md:py-2.5 rounded-xl transition-colors flex flex-col md:flex-row items-center md:items-start justify-center md:justify-start gap-1 md:gap-2.5 cursor-pointer ${
                navSection === 'patrol'
                  ? 'text-[var(--sb-text)]'
                  : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
              }`}
            >
              <Radar
                className={`w-4 h-4 shrink-0 md:mt-0.5 ${
                  navSection === 'patrol' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-subtle)]'
                }`}
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <div className="text-[11px] md:text-[13px] font-medium truncate">主动巡检</div>
                <div className="hidden md:block text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                  异常规则与群推送
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setNavSection('usage');
                setEditor(null);
                setStatusMsg(null);
              }}
              style={
                navSection === 'usage' ? { background: 'var(--sb-card-bg)', border: '1px solid var(--sb-card-border)' } : { border: '1px solid transparent' }
              }
              className={`md:w-full text-center md:text-left px-1.5 md:px-3.5 py-2 md:py-2.5 rounded-xl transition-colors flex flex-col md:flex-row items-center md:items-start justify-center md:justify-start gap-1 md:gap-2.5 cursor-pointer ${
                navSection === 'usage'
                  ? 'text-[var(--sb-text)]'
                  : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
              }`}
            >
              <BarChart3
                className={`w-4 h-4 shrink-0 md:mt-0.5 ${
                  navSection === 'usage' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-subtle)]'
                }`}
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <div className="text-[11px] md:text-[13px] font-medium truncate">使用概览</div>
                <div className="hidden md:block text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                  本地活跃与能力统计
                </div>
              </div>
            </button>
          </nav>

          {navSection === 'amazon' ? (
            <div className="flex-1 min-w-0 overflow-y-auto">
              <AmazonSettingsTab />
            </div>
          ) : navSection === 'patrol' ? (
            <div className="flex-1 min-w-0 overflow-y-auto">
              <PatrolSettingsTab
                models={modelsState.models}
                onOpenPatrolSession={(sid) => {
                  onOpenPatrolSession?.(sid);
                  onClose();
                }}
              />
            </div>
          ) : navSection === 'usage' ? (
            <UsageOverviewTab />
          ) : editor ? (
            <ModelEditorForm
              editor={editor}
              saving={saving}
              statusMsg={statusMsg}
              onChangeEditor={setEditor}
              onBack={() => {
                setEditor(null);
                setStatusMsg(null);
              }}
              onSubmit={handleSaveEditor}
            />
          ) : (
            <ModelListView
              modelsState={modelsState}
              busyModelId={busyModelId}
              confirmDeleteId={confirmDeleteId}
              statusMsg={statusMsg}
              onCreateModel={openCreateEditor}
              onEditModel={openEditEditor}
              onRequestDelete={setConfirmDeleteId}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onConfirmDelete={(m) => void handleDeleteModel(m)}
            />
          )}
        </div>
        )}
      </div>
    </div>,
    document.body
  );
}
