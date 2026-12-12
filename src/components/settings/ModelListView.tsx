'use client';

import { Alert, AlertDescription } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Tooltip } from '../Tooltip';
import { Button } from '../ui/button';

import { Check, FlaskConical, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { ModelProfile, ModelRegistryState } from '@/hooks/useHarnessSession';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';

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
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-16 shrink-0 items-center justify-between gap-3 px-5 py-2 md:min-h-20 md:pr-16 md:pl-7">
        <h3 className="flex items-center gap-2 text-lg font-semibold md:text-xl">
          已添加模型
          <span className="text-sm font-normal text-muted-foreground tabular-nums">{modelsState.models.length}</span>
        </h3>
        <Button type="button" className="max-sm:min-h-11" onClick={onCreateModel}>
          <Plus data-icon="inline-start" />
          新增模型
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 md:px-7">
        {statusMsg && (
          <Alert variant={statusMsg.type === 'err' ? 'destructive' : 'default'} className="mb-3">
            {statusMsg.type === 'ok' && <Check className="text-success" />}
            <AlertDescription>{statusMsg.text}</AlertDescription>
          </Alert>
        )}
        <ul className="divide-y divide-divider">
          {modelsState.models.map((m) => {
            const canDelete = m.id !== 'demo-builtin' && modelsState.models.length > 1;
            const isBusy = busyModelId === m.id;
            const demo = m.mode === 'demo';
            const title = m.label || m.modelName;
            return (
              <li key={m.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-4 @min-[660px]:grid-cols-[minmax(0,1fr)_184px_136px] @min-[660px]:py-5">
                <div className="col-span-full flex min-w-0 items-start gap-3 @min-[660px]:col-span-1">
                  <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-selected text-ink">
                    {demo ? <FlaskConical className="size-5" /> : <KeyRound className="size-5" />}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="truncate text-[15px] font-semibold" title={title}>{title}</h4>
                      <Badge variant="secondary" className={!demo && !m.hasApiKey ? 'text-warning' : undefined}>
                        {demo ? '演示' : m.hasApiKey ? '已保存密钥' : '缺少密钥'}
                      </Badge>
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-x-2 text-[13px] leading-5 text-muted-foreground">
                      {demo ? (
                        <span>使用模拟数据，无需密钥</span>
                      ) : (
                        <>
                          {m.label && m.label !== m.modelName && <span className="truncate" title={m.modelName}>{m.modelName}</span>}
                          {m.baseUrl && <span className="truncate" title={m.baseUrl}>{m.baseUrl}</span>}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-[13px] leading-5 text-muted-foreground tabular-nums @min-[380px]:pl-[52px] @min-[660px]:pl-0">
                  <div>每次最多 {m.maxSteps} 步</div>
                  <div>任务预算 {m.tokenBudget.toLocaleString('zh-CN')}<span className="hidden @min-[380px]:inline"> tokens</span></div>
                  <div>上下文窗口 {(m.contextWindow ?? DEFAULT_CONTEXT_WINDOW).toLocaleString('zh-CN')}<span className="hidden @min-[380px]:inline"> tokens</span></div>
                </div>
                <div className="flex items-center justify-end gap-1 max-sm:[&_button]:min-h-11">
                  {canDelete && confirmDeleteId === m.id ? (
                    <>
                      <Button type="button" variant="destructive" size="sm" disabled={isBusy} onClick={() => onConfirmDelete(m)}>
                        {isBusy ? '删除中…' : '确认删除'}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={onCancelDelete}>取消</Button>
                    </>
                  ) : (
                    <>
                      <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={() => onEditModel(m)}>
                        <Pencil data-icon="inline-start" />
                        编辑
                      </Button>
                      {canDelete ? (
                        <Tooltip content="删除模型">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={'删除模型 ' + title}
                            disabled={isBusy}
                            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:min-w-11"
                            onClick={() => onRequestDelete(m.id)}
                          >
                            <Trash2 />
                          </Button>
                        </Tooltip>
                      ) : <span aria-hidden className="w-11 sm:w-8" />}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
