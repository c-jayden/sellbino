import type { Metadata } from 'next';
import { TooltipProvider } from '@/components/ui/tooltip';
import './globals.css';

export const metadata: Metadata = {
  title: 'SellBino · 亚马逊店铺运营助手',
  description:
    '查看亚马逊店铺销售、广告和库存，追踪 FBA 货件，审核广告和 Listing 变更。',
};

/** 首屏防闪烁内联脚本：同步读取主题偏好，并在非本机公网域名下隐藏 Next.js 开发态左下角浮标 */
const THEME_INIT_SCRIPT = `(function(){try{var p=localStorage.getItem('sellbino_theme_pref_v2')||'system';var d=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';var h=location.hostname;if(h!=='localhost'&&h!=='127.0.0.1'){document.documentElement.dataset.publicHost='1';}}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased sellbino-ambient selection:bg-ink/20">
        <TooltipProvider delay={350}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
