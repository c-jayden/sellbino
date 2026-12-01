/**
 * Cloudflare Workers 自定义入口包装器（适配 @opennextjs/cloudflare）：
 * OpenNext 默认生成的 `.open-next/worker.js` 仅导出 `fetch`，不导出 Cron Triggers 所需的 `scheduled()`。
 * 此入口透传 Next.js 全部 HTTP 请求与 Durable Objects 导出，并在定时触发时内部调度 `/api/cron/sync-reports`，
 * 统一推进慢报表同步、定时主动巡检与 T+10 决策后窗归因复盘。
 */
import openNextWorker from './.open-next/worker.js';

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from './.open-next/worker.js';

const worker = {
  async fetch(request, env, ctx) {
    return openNextWorker.fetch(request, env, ctx);
  },

  async scheduled(controller, env, ctx) {
    const headers = new Headers({
      'x-sellbino-cron': controller?.cron || 'scheduled',
    });
    const secret = typeof env?.CRON_SECRET === 'string' ? env.CRON_SECRET.trim() : '';
    if (secret) {
      headers.set('authorization', `Bearer ${secret}`);
    }

    const cronReq = new Request('http://localhost/api/cron/sync-reports', {
      method: 'POST',
      headers,
    });

    const task = openNextWorker
      .fetch(cronReq, env, ctx)
      .then(async (res) => {
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          console.error(`[SellBino Cron] tick failed (${res.status}): ${text.slice(0, 300)}`);
        }
      })
      .catch((err) => {
        console.error('[SellBino Cron] tick threw error:', err);
      });

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};

export default worker;
