import assert from 'node:assert/strict';
import { parseAdsV3BatchResponse } from '../src/lib/amazon/ads-api';
import { LiveAmazonConnector } from '../src/lib/amazon/live-connector';
import type { AmazonLiveConfig, CampaignChange } from '../src/lib/amazon/types';
import { campaignImpact } from '../src/lib/harness/campaign-diff';
import { buildCampaignPreview, mutateAdCampaignTool } from '../src/lib/harness/tools/mutate-campaign';
import { classifyToolExecutionResult } from '../src/lib/outcomes/classifier';

/** 只模拟上游报文，运行真实的活动预览、复核及回执处理。 */
export async function evaluateAdsReceipts() {
  const config: AmazonLiveConfig = {
    region: 'NA', marketplaceId: 'fixture', dryRun: false,
    adsClientId: 'fixture-ads', adsClientSecret: 'fixture', adsRefreshToken: 'fixture', adsProfileId: 'fixture',
  };
  const connector = new LiveAmazonConnector('fixture', config);
  const change: CampaignChange & { reason: string } = {
    campaignId: 'C1', action: 'adjust_budget_bid', newBid: 1.7, newDailyBudget: 110, reason: 'fixture',
  };
  const campaign = { campaignId: 'C1', state: 'ENABLED', name: 'fixture', budget: { budget: 100 } };
  const groups = [{ adGroupId: 'A', defaultBid: 2 }, { adGroupId: 'B', defaultBid: 2 }];
  const writes: string[] = [];
  let mode: 'ok' | 'missing' | 'timeout' = 'ok';
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/token')) return Response.json({ access_token: 'fixture', expires_in: 3600 });
    if (path.endsWith('/campaigns/list')) return Response.json({ campaigns: [campaign] });
    if (path.endsWith('/adGroups/list')) return Response.json({ adGroups: groups });
    if (init?.method === 'PUT') writes.push(path);
    if (path === '/sp/campaigns') {
      return Response.json(mode === 'missing' ? {} : { campaigns: { success: [{ campaignId: 'C1' }] } });
    }
    if (path === '/sp/adGroups') {
      if (mode === 'timeout') throw new Error('Timeout');
      return Response.json({ adGroups: { success: [{ index: 0 }, { index: 1 }] } });
    }
    throw new Error(`Unexpected request: ${path}`);
  };

  try {
    const baseline = await connector.fetchCampaignBaseline(change);
    const rows = buildCampaignPreview(change, baseline).diffPreview;
    assert.deepEqual(rows.map((row) => row.before), ['$2.00', '$100.00', '2 个']);
    assert.equal(rows[0].impact, '-15.0%');
    assert.equal(campaignImpact('CPC 默认竞价', 1.85, 1.7), '-8.1%');
    assert.equal(mutateAdCampaignTool.parameters.safeParse({ ...change, newBid: 10.01 }).success, false);
    assert.equal(mutateAdCampaignTool.parameters.safeParse({ ...change, newDailyBudget: 100.001 }).success, false);
    assert.ok(buildCampaignPreview(change).blockedReason);
    assert.equal((await connector.mutateCampaign(change)).applied, false);
    const dryRun = new LiveAmazonConnector('fixture', { ...config, dryRun: true });
    assert.equal((await dryRun.mutateCampaign(change, baseline)).status, 'DRY_RUN_VALIDATED');

    groups[0].defaultBid = 1.5;
    const mixed = await connector.fetchCampaignBaseline(change);
    const mixedPreview = buildCampaignPreview(change, mixed);
    assert.ok(mixedPreview.blockedReason);
    assert.equal(mixedPreview.diffPreview[0].before, '$1.50 – $2.00');
    assert.equal((await connector.mutateCampaign(change, mixed)).applied, false);
    assert.equal((await connector.mutateCampaign(change, baseline)).applied, false);
    groups[0].defaultBid = 2;
    campaign.budget.budget = 150;
    assert.equal((await connector.mutateCampaign(change, baseline)).applied, false);
    campaign.budget.budget = 100;
    groups[0].adGroupId = 'C';
    assert.equal((await connector.mutateCampaign(change, baseline)).applied, false);
    assert.equal(writes.length, 0);

    groups[0].adGroupId = 'A';
    groups.reverse();
    const success = await connector.mutateCampaign(change, baseline);
    assert.equal(success.status, 'APPLIED_TO_AMAZON_ADS');
    assert.deepEqual(success.before, { bid: 2, dailyBudget: 100, status: 'enabled', adGroupIds: ['A', 'B'] });
    assert.equal(success.after.bid, 1.7);
    assert.equal(success.after.dailyBudget, 110);
    mode = 'timeout';
    const partial = await connector.mutateCampaign(change, baseline);
    assert.equal(partial.status, 'PARTIALLY_APPLIED');
    assert.equal(partial.succeededTargetCount, 1);
    assert.equal(partial.after.dailyBudget, 110);
    assert.equal(partial.after.bid, undefined);
    assert.deepEqual(partial.unverifiedTargetIds, ['A', 'B']);

    mode = 'missing';
    writes.length = 0;
    const unknown = await connector.mutateCampaign(change, baseline);
    assert.equal(unknown.status, 'STATUS_UNVERIFIED');
    assert.equal(classifyToolExecutionResult('mutate_ad_campaign', unknown).isUnverified, true);
    assert.deepEqual(writes, ['/sp/campaigns']);
    const negatives = await connector.addNegativeKeywords({ campaignId: 'C1', keywords: ['test'], matchType: 'NEGATIVE_EXACT' });
    assert.equal(negatives.status, 'STATUS_UNVERIFIED');
    const inconsistent = parseAdsV3BatchResponse(
      { success: [{ index: 0 }, { index: 0 }, { index: 1, adGroupId: 'X' }] }, 'adGroups', ['A', 'B'], 'adGroup'
    );
    assert.equal(inconsistent.succeededCount, 0);
    assert.deepEqual(inconsistent.unverifiedTargetIds, ['A', 'B']);
  } finally {
    globalThis.fetch = original;
  }
}
