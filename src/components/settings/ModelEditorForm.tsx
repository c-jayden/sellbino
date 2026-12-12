'use client';

import React from 'react';
import { ArrowLeft, Save } from 'lucide-react';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
import { Alert, AlertDescription } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '../ui/field';
import { Input } from '../ui/input';
import { Spinner } from '../ui/spinner';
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
  const { profile } = editor;
  const updateProfile = (changes: Partial<ModelProfile>) => {
    onChangeEditor((prev) => prev && { ...prev, profile: { ...prev.profile, ...changes } });
  };

  return (
    <form noValidate onSubmit={onSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-16 shrink-0 items-center gap-3 px-5 md:min-h-20 md:pr-16 md:pl-7">
        <Button type="button" variant="outline" size="icon-sm" aria-label="返回列表" className="max-sm:size-11" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <h3 className="truncate text-lg font-semibold md:text-xl">
          {editor.isNew ? '新增模型' : '编辑模型 · ' + (profile.label || profile.modelName)}
        </h3>
      </div>

      <FieldGroup className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5 md:px-7 md:pb-7 [&_[data-slot=input]]:h-11 sm:[&_[data-slot=input]]:h-10">
        {statusMsg && (
          <Alert variant={statusMsg.type === 'err' ? 'destructive' : 'default'}>
            <AlertDescription>{statusMsg.text}</AlertDescription>
          </Alert>
        )}
        {profile.mode === 'demo' ? (
          <Alert>
            <AlertDescription>演示模型使用模拟数据，以下限制对每次任务生效。</AlertDescription>
          </Alert>
        ) : (
          <>
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="model-label">显示名称</FieldLabel>
                <Input
                  id="model-label"
                  value={profile.label}
                  placeholder="如 DeepSeek V3 / GPT-4o"
                  onChange={(e) => updateProfile({ label: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="model-name">Model ID <span className="text-destructive">*</span></FieldLabel>
                <Input
                  id="model-name"
                  required
                  value={profile.modelName}
                  placeholder="如 gpt-4o-mini / deepseek-chat"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => updateProfile({ modelName: e.target.value })}
                  onBlur={(e) => {
                    const modelName = e.target.value.trim();
                    if (modelName && !profile.label.trim()) updateProfile({ modelName, label: modelName });
                  }}
                />
              </Field>
            </FieldGroup>
            <Field>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <FieldLabel htmlFor="model-base-url">Base URL <span className="text-destructive">*</span></FieldLabel>
                <div className="flex flex-wrap gap-1">
                  <Button type="button" variant="link" size="xs" className="max-sm:min-h-11" onClick={() => updateProfile({
                    label: profile.label || 'OpenAI GPT',
                    baseUrl: 'https://api.openai.com/v1',
                    modelName: 'gpt-4o-mini',
                  })}>填入 OpenAI</Button>
                  <Button type="button" variant="link" size="xs" className="max-sm:min-h-11" onClick={() => updateProfile({
                    label: profile.label || 'DeepSeek',
                    baseUrl: 'https://api.deepseek.com/v1',
                    modelName: 'deepseek-chat',
                  })}>填入 DeepSeek</Button>
                </div>
              </div>
              <Input
                id="model-base-url"
                required
                value={profile.baseUrl}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => updateProfile({ baseUrl: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="model-api-key">
                API Key
                {profile.hasApiKey && <Badge variant="secondary">已保存</Badge>}
              </FieldLabel>
              <PasswordInput
                id="model-api-key"
                autoComplete="off"
                spellCheck={false}
                placeholder={profile.hasApiKey ? '已安全保存，留空保持不变' : 'sk-...'}
                value={editor.apiKeyInput}
                onChange={(e) => onChangeEditor((prev) => prev && { ...prev, apiKeyInput: e.target.value })}
              />
            </Field>
          </>
        )}

        <FieldGroup className="grid gap-4 @min-[488px]/field-group:grid-cols-3">
          <Field className="min-w-0">
            <FieldLabel htmlFor="model-max-steps">任务步数上限</FieldLabel>
            <GlassStepperInput
              id="model-max-steps"
              value={profile.maxSteps}
              min={1}
              max={15}
              step={1}
              onCommit={(maxSteps) => updateProfile({ maxSteps })}
            />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="model-token-budget">单次任务 Token 预算</FieldLabel>
            <GlassStepperInput
              id="model-token-budget"
              value={profile.tokenBudget}
              min={2000}
              max={200000}
              step={5000}
              onCommit={(tokenBudget) => updateProfile({ tokenBudget })}
            />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="model-context-window">上下文窗口（Tokens）</FieldLabel>
            <GlassStepperInput
              id="model-context-window"
              value={profile.contextWindow ?? DEFAULT_CONTEXT_WINDOW}
              min={1}
              max={Number.MAX_SAFE_INTEGER}
              step={10000}
              onCommit={(contextWindow) => updateProfile({ contextWindow })}
            />
          </Field>
          <FieldDescription className="col-span-full text-[13px]">
            同一任务的多轮调用共用预算。上下文窗口是模型单次调用的输入与输出总上限。
          </FieldDescription>
        </FieldGroup>
      </FieldGroup>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-divider px-5 py-4 md:px-7">
        {profile.mode === 'llm' && <span className="text-[13px] leading-5 text-muted-foreground">密钥仅加密保存在服务端</span>}
        <div className="ml-auto flex gap-2 max-sm:[&_button]:min-h-11">
          <Button type="button" variant="outline" onClick={onBack}>取消</Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner data-icon="inline-start" /> : <Save data-icon="inline-start" />}
            {editor.isNew ? '创建模型' : '保存更改'}
          </Button>
        </div>
      </div>
    </form>
  );
}
