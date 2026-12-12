'use client';

import React from 'react';
import { Button } from '../ui/button';
import { Field, FieldGroup, FieldLabel } from '../ui/field';
import { Input } from '../ui/input';
import { Spinner } from '../ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

interface TeamMemberFormProps {
  username: string;
  displayName: string;
  canApprove: boolean;
  busy: boolean;
  submitLabel: string;
  displayPlaceholder: string;
  className?: string;
  style?: React.CSSProperties;
  usernameInputRef?: React.RefObject<HTMLInputElement | null>;
  onUsernameChange: (val: string) => void;
  onDisplayNameChange: (val: string) => void;
  onCanApproveChange: (val: boolean) => void;
  onSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

/** 团队子账号内联表单条（复用于新增子账号与编辑子账号，消除重复表单 JSX） */
export function TeamMemberForm({
  username,
  displayName,
  canApprove,
  busy,
  submitLabel,
  displayPlaceholder,
  className = '',
  style,
  usernameInputRef,
  onUsernameChange,
  onDisplayNameChange,
  onCanApproveChange,
  onSubmit,
  onCancel,
}: TeamMemberFormProps) {
  const key = React.useId();
  return (
    <form noValidate onSubmit={onSubmit} style={style} className={className}>
      <FieldGroup className="grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_auto_auto] [&_input]:h-11 md:[&_input]:h-9">
        <Field className="min-w-0">
          <FieldLabel htmlFor={key + '-username'}>用户名</FieldLabel>
          <Input
            id={key + '-username'}
            ref={usernameInputRef}
            value={username}
            onChange={(e) => onUsernameChange(e.target.value)}
            placeholder="3–24 位字符"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </Field>
        <Field className="min-w-0">
          <FieldLabel htmlFor={key + '-display-name'}>显示名称</FieldLabel>
          <Input
            id={key + '-display-name'}
            value={displayName}
            onChange={(e) => onDisplayNameChange(e.target.value)}
            placeholder={displayPlaceholder}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </Field>
        <ToggleGroup
          aria-label="子账号权限"
          value={[canApprove ? 'approve' : 'view']}
          onValueChange={([choice]) => { if (choice) onCanApproveChange(choice === 'approve'); }}
          variant="outline" spacing={0} size="sm"
          className="col-span-full w-full md:col-auto md:w-auto"
        >
          <ToggleGroupItem className="min-h-11 flex-1 md:min-h-9" value="view">仅查看</ToggleGroupItem>
          <ToggleGroupItem className="min-h-11 flex-1 md:min-h-9" value="approve">允许审批</ToggleGroupItem>
        </ToggleGroup>
        <div className="col-span-full flex justify-end gap-2 md:col-auto max-md:[&_button]:min-h-11">
          <Button type="button" variant="outline" onClick={onCancel}>取消</Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner data-icon="inline-start" />}
            {submitLabel}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
