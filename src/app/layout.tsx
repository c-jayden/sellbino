import type { Metadata } from 'next';
import { TooltipProvider } from '@/components/ui/tooltip';
import './globals.css';

export const metadata: Metadata = {
  title: 'SellBino · 亚马逊智能运营工作台',
  description:
    '直连亚马逊店铺库存、在途货件与广告数据的 AI 智能运营工作台，支持异常巡检、搜索词诊断、原创 Listing 优化与高危变更人工审批。',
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
      <body className="antialiased sellbino-ambient selection:bg-[#3B66D4]/20">
        <TooltipProvider delay={350}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
