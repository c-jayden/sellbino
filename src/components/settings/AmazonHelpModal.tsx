'use client';

import React from 'react';
import { Check, Copy, HelpCircle } from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

interface AmazonHelpModalProps {
  type: 'sp' | 'ads';
  callbackUrl: string;
  adsAuthUrl: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => Promise<void>;
  onClose: () => void;
}

/** SP-API 与 Ads API v3 独立配置帮助弹窗 */
export function AmazonHelpModal({
  type,
  callbackUrl,
  adsAuthUrl,
  copiedKey,
  onCopy,
  onClose,
}: AmazonHelpModalProps) {
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(90vw,740px)]">
        <DialogHeader className="min-h-14 justify-center border-b pr-14 pl-5">
          <DialogTitle className="flex items-center gap-2">
            <HelpCircle className="size-4 text-muted-foreground" />
            {type === 'sp' ? 'SP-API 配置指南' : 'Ads API 配置指南'}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5 text-sm leading-relaxed text-muted-foreground">
          {type === 'sp' ? (
            <>
              <StepCard num={1} title="创建 SP-API 私有应用">
                <p>
                  登录 Seller Central → <strong className="text-foreground">Apps &amp; Services → Develop Apps → Add new app client</strong>，类型选 <strong className="text-foreground">SP API</strong>，勾选以下权限后保存：
                </p>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[
                    { en: 'Inventory and Order Tracking', zh: '库存和订单追踪' },
                    { en: 'Product Listing', zh: '商品信息' },
                    { en: 'Amazon Fulfillment', zh: '亚马逊物流' },
                    { en: 'Pricing', zh: '定价' },
                  ].map((role) => (
                    <span
                      key={role.en}
                      className="rounded-md border bg-muted px-2 py-1 text-[13px] leading-5 text-foreground"
                    >
                      <span className="font-mono">{role.en}</span>
                      <span className="text-muted-foreground ml-1">({role.zh})</span>
                    </span>
                  ))}
                </div>
              </StepCard>
              <StepCard num={2} title="复制 Client ID 与 Client Secret">
                <p>
                  在应用列表点击 <strong className="text-foreground">View</strong>（LWA credentials），复制 Client ID 和 Client Secret 填入表单。
                </p>
              </StepCard>
              <StepCard num={3} title="复制 Refresh Token">
                <p>
                  点击应用右侧 <strong className="text-foreground">Authorize → Authorize app</strong>，复制生成的 <code className="font-mono text-[13px] text-foreground">Atzr|...</code> 填入表单并点击「保存并验证」。
                </p>
              </StepCard>
            </>
          ) : (
            <>
              <StepCard num={1} title="在 LWA 控制台添加回调地址">
                <p>
                  打开 <strong className="text-foreground">Login with Amazon 控制台</strong> → 你的广告 Security Profile → <strong className="text-foreground">Web Settings → Allowed Return URLs</strong>，填入以下地址并保存：
                </p>
                <CopyBlock
                  text={callbackUrl}
                  copied={copiedKey === 'help-cb'}
                  onCopy={() => void onCopy('help-cb', callbackUrl)}
                />
              </StepCard>

              <StepCard num={2} title="在店铺浏览器中打开授权链接">
                <p>
                  先在设置页填好 <strong className="text-foreground">Client ID</strong> 与 <strong className="text-foreground">Client Secret</strong>，再复制下方链接到登录了亚马逊广告后台的浏览器中打开，点击 <strong className="text-foreground">允许 (Allow)</strong>：
                </p>
                <CopyBlock
                  text={adsAuthUrl}
                  copied={copiedKey === 'help-auth'}
                  onCopy={() => void onCopy('help-auth', adsAuthUrl)}
                />
              </StepCard>

              <StepCard num={3} title="复制跳转后的地址栏链接并保存">
                <p>
                  点允许后会跳转到回调页（显示 404 不影响），直接复制浏览器地址栏的<strong className="text-foreground">整条链接</strong>（5 分钟内有效），粘贴回「授权码或 Refresh Token」输入框后点击「保存并验证」。
                </p>
              </StepCard>
            </>
          )}
        </div>

        <DialogFooter className="m-0 shrink-0 max-sm:[&_button]:min-h-11">
          <DialogClose render={<Button />}>我知道了</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StepCard({
  num,
  title,
  children,
}: {
  num: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3 pb-4 last:pb-0">
      <div className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-sm font-medium">
        {num}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm wrap-anywhere">
        <div className="font-semibold text-foreground">{title}</div>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

function CopyBlock({
  text,
  copied,
  onCopy,
}: {
  text: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="mt-2 flex flex-col items-end gap-2 rounded-lg border bg-muted/50 p-3 sm:flex-row sm:items-center">
      <pre className="m-0 min-w-0 flex-1 font-mono text-[13px] leading-5 break-all whitespace-pre-wrap">
        {text}
      </pre>
      <Button type="button" variant="outline" size="sm" onClick={onCopy} className="min-w-20 max-sm:min-h-11">
        {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
        {copied ? '已复制' : '复制'}
      </Button>
    </div>
  );
}
