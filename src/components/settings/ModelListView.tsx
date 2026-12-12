'use client';

import { Alert, AlertDescription } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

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
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h3 className="font-semibold">模型配置</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            管理 OpenAI 兼容模型和调用限制。API Key 仅加密保存在服务端。
          </p>
        </div>
        <Button type="button" onClick={onCreateModel}>
          <Plus data-icon="inline-start" />
          新增模型
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {statusMsg && (
          <Alert variant={statusMsg.type === 'err' ? 'destructive' : 'default'} className="mb-3">
            {statusMsg.type === 'ok' && <Check className="text-success" />}
            <AlertDescription>{statusMsg.text}</AlertDescription>
          </Alert>
        )}
        <div className="divide-y">
          {modelsState.models.map((m) => {
            const canDelete = m.id !== 'demo-builtin' && modelsState.models.length > 1;
            const isBusy = busyModelId === m.id;
            return (
              <div key={m.id} className="flex flex-col justify-between gap-3 py-3 first:pt-0 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{m.label || m.modelName}</span>
                    <Badge variant="secondary">
                      {m.mode === 'demo' ? '内置演示' : m.hasApiKey ? 'Key 已保存' : '未填 Key'}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="max-w-56 truncate">{m.mode === 'demo' ? 'demo-harness' : m.modelName}</span>
                    {m.mode === 'llm' && m.baseUrl && <span className="max-w-64 truncate">{m.baseUrl}</span>}
                    <span>最多 {m.maxSteps} 步</span>
                    <span>{Math.round(m.tokenBudget / 1000)}k tokens</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={() => onEditModel(m)}>
                    <Pencil data-icon="inline-start" />
                    编辑
                  </Button>
                  {canDelete && (confirmDeleteId === m.id ? (
                    <>
                      <Button type="button" variant="destructive" size="sm" disabled={isBusy} onClick={() => onConfirmDelete(m)}>
                        {isBusy ? '删除中...' : '确认删除'}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={onCancelDelete}>取消</Button>
                    </>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={() => onRequestDelete(m.id)}>
                      <Trash2 data-icon="inline-start" />
                      删除
                    </Button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
