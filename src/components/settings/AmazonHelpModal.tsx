'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, HelpCircle, X } from 'lucide-react';
import { Tooltip } from '../Tooltip';

interface AmazonHelpModalProps {
  type: 'sp' | 'ads';
  callbackUrl: string;
  adsAuthUrl: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => Promise<void>;
  onClose: () => void;
}

/** SP-API 与 Ads API v3 独立配置帮助弹窗（Portal 挂载至 body，全屏遮罩） */
export function AmazonHelpModal({
  type,
  callbackUrl,
  adsAuthUrl,
  copiedKey,
  onCopy,
  onClose,
}: AmazonHelpModalProps) {
  const modalContent = (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-[6px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--sb-bg)',
          border: '0.5px solid var(--sb-panel-border)',
          boxShadow: '0 28px 80px -20px rgba(0, 0, 0, 0.45)',
        }}
        className="w-[90vw] max-w-[740px] max-h-[82vh] rounded-2xl overflow-hidden flex flex-col animate-sb-enter"
      >
        <div className="px-6 py-4 hairline-b flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <HelpCircle className="w-4 h-4 text-[var(--sb-accent)]" />
            <div>
              <h4 className="text-sm font-semibold text-[var(--sb-text)]">
                {type === 'sp' ? 'SP-API 配置指南' : 'Amazon Ads API 配置指南'}
              </h4>
            </div>
          </div>
          <Tooltip content="关闭">
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="p-1.5 rounded-xl text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        <div className="p-6 space-y-4 text-[13px] leading-relaxed text-[var(--sb-text-muted)] flex-1 overflow-y-auto">
          {type === 'sp' ? (
            <>
              <StepCard num={1} title="创建 SP-API 私有应用">
                <p>
                  登录 Seller Central → <strong className="text-[var(--sb-text)]">Apps &amp; Services → Develop Apps → Add new app client</strong>，类型选 <strong className="text-[var(--sb-text)]">SP API</strong>，勾选以下权限后保存：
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
                      style={{
                        background: 'var(--sb-pill-bg)',
                        border: '0.5px solid var(--sb-card-border)',
                      }}
                      className="px-2 py-0.5 rounded-md text-[10px] text-[var(--sb-text)]"
                    >
                      <span className="font-mono">{role.en}</span>
                      <span className="text-[var(--sb-text-muted)] ml-1">({role.zh})</span>
                    </span>
                  ))}
                </div>
              </StepCard>
              <StepCard num={2} title="复制 Client ID 与 Client Secret">
                <p>
                  在应用列表点击 <strong className="text-[var(--sb-text)]">View</strong>（LWA credentials），复制 Client ID 和 Client Secret 填入表单。
                </p>
              </StepCard>
              <StepCard num={3} title="复制 Refresh Token">
                <p>
                  点击应用右侧 <strong className="text-[var(--sb-text)]">Authorize → Authorize app</strong>，复制生成的 <code className="font-mono text-[11px] text-[var(--sb-text)]">Atzr|...</code> 填入表单并点击「保存并验证」。
                </p>
              </StepCard>
            </>
          ) : (
            <>
              <StepCard num={1} title="在 LWA 控制台添加回调地址">
                <p>
                  打开 <strong className="text-[var(--sb-text)]">Login with Amazon 控制台</strong> → 你的广告 Security Profile → <strong className="text-[var(--sb-text)]">Web Settings → Allowed Return URLs</strong>，填入以下地址并保存：
                </p>
                <CopyBlock
                  text={callbackUrl}
                  copied={copiedKey === 'help-cb'}
                  onCopy={() => void onCopy('help-cb', callbackUrl)}
                />
              </StepCard>

              <StepCard num={2} title="在店铺浏览器中打开授权链接">
                <p>
                  先在设置页填好 <strong className="text-[var(--sb-text)]">Client ID</strong> 与 <strong className="text-[var(--sb-text)]">Client Secret</strong>，再复制下方链接到登录了亚马逊广告后台的浏览器中打开，点击 <strong className="text-[var(--sb-text)]">允许 (Allow)</strong>：
                </p>
                <CopyBlock
                  text={adsAuthUrl}
                  copied={copiedKey === 'help-auth'}
                  onCopy={() => void onCopy('help-auth', adsAuthUrl)}
                />
              </StepCard>

              <StepCard num={3} title="复制跳转后的地址栏链接并保存">
                <p>
                  点允许后会跳转到回调页（显示 404 不影响），直接复制浏览器地址栏的<strong className="text-[var(--sb-text)]">整条链接</strong>（5 分钟内有效），粘贴回「授权码 / Refresh Token」输入框后点击「保存并验证」。
                </p>
              </StepCard>
            </>
          )}
        </div>

        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-5 py-3 flex justify-end"
        >
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'var(--sb-accent)' }}
            className="px-4 py-1.5 rounded-xl text-xs font-medium text-white hover:opacity-90 cursor-pointer"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modalContent, document.body);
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
    <div
      style={{
        background: 'var(--sb-card-bg)',
        border: '0.5px solid var(--sb-card-border)',
      }}
      className="rounded-xl p-3.5 flex gap-3"
    >
      <div
        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
        className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 mt-0.5"
      >
        {num}
      </div>
      <div className="min-w-0 flex-1 space-y-1 text-[11.5px]">
        <div className="font-semibold text-[var(--sb-text)]">{title}</div>
        <div className="text-[var(--sb-text-muted)]">{children}</div>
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
    <div
      style={{
        background: 'var(--sb-pill-bg)',
        border: '0.5px solid var(--sb-card-border)',
      }}
      className="mt-1.5 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2"
    >
      <pre className="font-mono text-[10.5px] leading-relaxed text-[var(--sb-text)] whitespace-pre-wrap break-all flex-1 m-0">
        {text}
      </pre>
      <button
        type="button"
        onClick={onCopy}
        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium shrink-0 cursor-pointer"
      >
        {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  );
}
