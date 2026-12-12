'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { ChartColumn, Cpu, Store, ScanSearch } from 'lucide-react';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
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
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

const sections = [
  { id: 'model', label: '模型配置', icon: Cpu },
  { id: 'amazon', label: '亚马逊', icon: Store },
  { id: 'patrol', label: '主动巡检', icon: ScanSearch },
  { id: 'usage', label: '使用概览', icon: ChartColumn },
] as const;

function subscribeWideLayout(notify: () => void) {
  const media = window.matchMedia('(min-width: 768px)');
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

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
  const [navSection, setNavSection] = useState<(typeof sections)[number]['id']>('model');
  const wide = useSyncExternalStore(
    subscribeWideLayout,
    () => window.matchMedia('(min-width: 768px)').matches,
    () => false
  );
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
      contextWindow: m.contextWindow,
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
        contextWindow: DEFAULT_CONTEXT_WINDOW,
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
          { defaultModelId: modelsState.defaultModelId, models: nextModels },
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === 'escape-key' && editor) {
          details.cancel();
          setEditor(null);
          setStatusMsg(null);
          return;
        }
        onClose();
      }}
    >
      <DialogContent className="flex h-[94dvh] max-h-[760px] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-clip p-0 sm:h-[82dvh] sm:max-h-[600px] sm:max-w-[min(94vw,1024px)] md:[&>[data-slot=dialog-close]]:top-6">
        {!isOwner ? (
          <>
            <DialogHeader className="min-h-14 shrink-0 justify-center border-b px-5 pr-14 sm:min-h-20 sm:pl-7">
              <DialogTitle className="text-lg font-semibold">运营策略</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <StrategySettingsTab />
            </div>
          </>
        ) : (
          <Tabs
            value={navSection}
            orientation={wide ? 'vertical' : 'horizontal'}
            onValueChange={(value) => {
              const section = sections.find(({ id }) => id === value);
              if (!section) return;
              setNavSection(section.id);
              setEditor(null);
              setStatusMsg(null);
            }}
            className="isolate min-h-0 flex-1 gap-0"
          >
            <div className="shrink-0 md:w-44 md:overflow-y-auto md:bg-sidebar md:px-3 lg:w-48 lg:px-4">
              <DialogHeader className="min-h-14 justify-center px-5 pr-14 md:min-h-20 md:px-3">
                <DialogTitle className="text-xl font-semibold">系统设置</DialogTitle>
              </DialogHeader>
              <TabsList
                aria-label="设置分类"
                className="min-h-12 w-full gap-1 rounded-none bg-transparent px-2 pt-0 pb-1 md:items-stretch md:p-0"
              >
                {sections.map(({ id, icon: Icon, label }) => (
                  <TabsTrigger
                    key={id}
                    value={id}
                    className="min-h-11 min-w-0 gap-3 rounded-lg px-1 text-sm hover:bg-accent data-active:bg-selected data-active:text-ink data-active:hover:bg-selected data-active:hover:text-ink group-data-[variant=default]/tabs-list:data-active:shadow-none md:flex-none md:px-3"
                  >
                    <Icon className="hidden md:block" />
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <TabsContent value="model" className="flex min-h-0 min-w-0 flex-col">
              {editor ? (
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
            </TabsContent>
            <TabsContent value="amazon" className="min-h-0 min-w-0 overflow-y-auto md:scroll-pt-20">
              <AmazonSettingsTab />
            </TabsContent>
            <TabsContent value="patrol" className="min-h-0 min-w-0 overflow-y-auto md:scroll-pt-20">
              <PatrolSettingsTab
                models={modelsState.models}
                onOpenPatrolSession={(sid) => {
                  onOpenPatrolSession?.(sid);
                  onClose();
                }}
              />
            </TabsContent>
            <TabsContent value="usage" className="flex min-h-0 min-w-0 flex-col">
              <UsageOverviewTab />
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
