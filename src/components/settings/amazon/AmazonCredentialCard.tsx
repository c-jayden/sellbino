'use client';

import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import React from 'react';
import { ChevronDown, ChevronUp, HelpCircle } from 'lucide-react';
import { PasswordInput } from '../../ui/PasswordInput';

interface AmazonCredentialCardProps {
  icon: React.ReactNode;
  title: string;
  helpTitle: string;
  helpLinkText: string;
  statusNode: React.ReactNode;
  verified: boolean;
  expanded: boolean;
  saving: boolean;
  disableSave: boolean;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  clientIdPlaceholder: string;
  clientSecretPlaceholder: string;
  refreshTokenLabel: string;
  refreshTokenPlaceholder: string;
  onToggleExpand: () => void;
  onOpenHelp: () => void;
  onClientIdChange: (val: string) => void;
  onClientSecretChange: (val: string) => void;
  onRefreshTokenChange: (val: string) => void;
  onSaveAndVerify: () => void;
}

/** 可复用的亚马逊接口授权折叠卡片（同时承载 SP-API 与 Ads API v3 凭证配置，消除重复 JSX） */
export function AmazonCredentialCard({
  icon,
  title,
  helpTitle,
  helpLinkText,
  statusNode,
  verified,
  expanded,
  saving,
  disableSave,
  clientId,
  clientSecret,
  refreshToken,
  clientIdPlaceholder,
  clientSecretPlaceholder,
  refreshTokenLabel,
  refreshTokenPlaceholder,
  onToggleExpand,
  onOpenHelp,
  onClientIdChange,
  onClientSecretChange,
  onRefreshTokenChange,
  onSaveAndVerify,
}: AmazonCredentialCardProps) {
  const id = React.useId();
  return (
    <Collapsible open={expanded} onOpenChange={onToggleExpand} className="rounded-xl border">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="text-sm font-medium">{title}</span>
              <Button variant="ghost" size="icon-xs" onClick={onOpenHelp} title={helpTitle} aria-label={helpTitle}>
                <HelpCircle />
              </Button>
            </div>
            <div className="text-xs break-all text-muted-foreground">{statusNode}</div>
          </div>
        </div>
        <CollapsibleTrigger render={<Button variant="outline" size="sm" className="min-h-10 sm:min-h-8" />}>
          {expanded ? '收起' : verified ? '修改凭证' : '去配置'}
          {expanded ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <FieldGroup className="gap-4 border-t p-4">
          <FieldGroup className="grid gap-4 lg:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={id + '-client-id'}>Client ID</FieldLabel>
              <Input
                id={id + '-client-id'}
                placeholder={clientIdPlaceholder}
                value={clientId}
                autoComplete="off"
                onChange={(e) => onClientIdChange(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={id + '-secret'}>Client Secret</FieldLabel>
              <PasswordInput
                id={id + '-secret'}
                autoComplete="off"
                placeholder={clientSecretPlaceholder}
                value={clientSecret}
                onChange={(e) => onClientSecretChange(e.target.value)}
              />
            </Field>
          </FieldGroup>
          <Field>
            <FieldLabel htmlFor={id + '-token'}>{refreshTokenLabel}</FieldLabel>
            <PasswordInput
              id={id + '-token'}
              autoComplete="off"
              placeholder={refreshTokenPlaceholder}
              value={refreshToken}
              onChange={(e) => onRefreshTokenChange(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="link" size="sm" onClick={onOpenHelp}>
              <HelpCircle data-icon="inline-start" />
              {helpLinkText}
            </Button>
            <Button type="button" disabled={disableSave} onClick={onSaveAndVerify}>
              {saving && <Spinner data-icon="inline-start" />}
              保存并验证
            </Button>
          </div>
        </FieldGroup>
      </CollapsibleContent>
    </Collapsible>
  );
}
