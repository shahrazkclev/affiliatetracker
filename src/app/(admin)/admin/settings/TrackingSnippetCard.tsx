"use client";

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Code, Terminal } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { motion } from "framer-motion";

export function TrackingSnippetCard({ portalUrl, orgId }: { portalUrl: string, orgId?: string }) {
    const trackingSnippetCode = `<!-- Affiliate Tracking Script -->
<script>
(function () {
  var CONFIG = {
    refParam: 'ref',
    viaParam: 'via',
    storageKey: 'cpoly_ref',
    timestampKey: 'cpoly_ref_ts',
    ttlDays: 30,
    debug: false,
    trackClickUrl: '${portalUrl}/api/track-click',
    trackPayPalUrl: '${portalUrl}/api/track-paypal',
    trackClickEnabled: true,
    orgId: '${orgId || ''}'
  };

  function log() {
    if (CONFIG.debug) console.log('[CP Affiliate]', ...arguments);
  }

  function getReferralCode() {
    var params = new URLSearchParams(window.location.search);
    var fromUrl = params.get(CONFIG.viaParam) || params.get(CONFIG.refParam);
    if (fromUrl && fromUrl.length > 0) return fromUrl;

    var stored = localStorage.getItem(CONFIG.storageKey);
    var ts = parseInt(localStorage.getItem(CONFIG.timestampKey) || '0', 10);
    if (stored && Date.now() - ts < CONFIG.ttlDays * 864e5) return stored;

    return null;
  }

  function storeReferralCode(code) {
    localStorage.setItem(CONFIG.storageKey, code);
    localStorage.setItem(CONFIG.timestampKey, Date.now().toString());
  }

  function updatePaymentLinks(code) {
    // 1. Stripe Payment Links & Pricing Tables
    document.querySelectorAll('a[href*="buy.stripe.com"]').forEach(function (el) {
      var href = el.getAttribute('href');
      if (href && !href.includes('client_reference_id')) {
        el.setAttribute('href', href + (href.includes('?') ? '&' : '?') + 'client_reference_id=' + encodeURIComponent(code));
      }
    });

    document.querySelectorAll('[pricing-table-id],[buy-button-id]').forEach(function (el) {
      el.setAttribute('client-reference-id', code);
    });

    // 2. PayPal Payment Links & Standard Forms
    var ppCode = String(code).slice(0, 127);
    document.querySelectorAll('a[href*="paypal.com"]').forEach(function (el) {
      var href = el.getAttribute('href');
      if (href && !href.includes('custom=') && !href.includes('custom_id=')) {
        var sep = href.includes('?') ? '&' : '?';
        el.setAttribute('href', href + sep + 'custom=' + encodeURIComponent(ppCode) + '&custom_id=' + encodeURIComponent(ppCode));
      }
    });

    document.querySelectorAll('form[action*="paypal.com"]').forEach(function (form) {
      var customInput = form.querySelector('input[name="custom"]');
      if (!customInput) {
        customInput = document.createElement('input');
        customInput.type = 'hidden';
        customInput.name = 'custom';
        form.appendChild(customInput);
      }
      customInput.value = ppCode;
    });
  }

  function trackPayPalOrder(orderId, customerEmail) {
    var code = getReferralCode();
    if (!orderId || !code) return Promise.resolve(null);
    return fetch(CONFIG.trackPayPalUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orgId: CONFIG.orgId,
        orderId: orderId,
        code: code,
        customerEmail: customerEmail || null
      }),
      keepalive: true,
    }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }

  function trackPayPalSubscription(subscriptionId, customerEmail) {
    var code = getReferralCode();
    if (!subscriptionId || !code) return Promise.resolve(null);
    return fetch(CONFIG.trackPayPalUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orgId: CONFIG.orgId,
        subscriptionId: subscriptionId,
        code: code,
        customerEmail: customerEmail || null
      }),
      keepalive: true,
    }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }

  window.AffiliateTracker = {
    getRef: getReferralCode,
    getCustomId: function () {
      var c = getReferralCode();
      return c ? String(c).slice(0, 127) : null;
    },
    trackPayPalOrder: trackPayPalOrder,
    trackPayPalSubscription: trackPayPalSubscription
  };

  function trackClick(code) {
    if (!CONFIG.trackClickEnabled) return;
    fetch(CONFIG.trackClickUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orgId: CONFIG.orgId,
        code: code,
        url: window.location.href,
        referrer: document.referrer
      }),
      keepalive: true,
    })
    .then(function(res) { return res.json(); })
    .then(function(data) {
        if (data.tracking_payload) {
            storeReferralCode(data.tracking_payload);
            updatePaymentLinks(data.tracking_payload);
        }
    })
    .catch(function () {});
  }

  function observe(code) {
    if (!window.MutationObserver) return;
    var observer = new MutationObserver(function () {
      updatePaymentLinks(getReferralCode() || code);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    var params = new URLSearchParams(window.location.search);
    var freshCode = params.get(CONFIG.viaParam) || params.get(CONFIG.refParam);
    if (freshCode) {
      storeReferralCode(freshCode);
      trackClick(freshCode);
    }

    var code = getReferralCode();
    if (!code) {
      log('No referral code found');
      window.AFFILIATE_TRACKER_READY = true;
      return;
    }

    log('Active referral code:', code);
    updatePaymentLinks(code);
    observe(code);
    window.AFFILIATE_TRACKER_READY = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
</script>`;
    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 200, damping: 20, delay: 0.1 }}
            className="w-full"
        >
        <Card className="bg-zinc-900 border-zinc-800/80 shadow-xl relative overflow-hidden group transition-all duration-300 hover:shadow-2xl hover:border-zinc-700/80">
            <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/5 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-700 pointer-events-none" />
            <CardHeader className="pb-4 border-b border-zinc-800/50 flex flex-row items-center justify-between relative z-10">
                <div>
                    <CardTitle className="text-sm font-semibold text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                        <Terminal className="w-4 h-4 text-emerald-400" /> Tracking Snippet
                    </CardTitle>
                    <CardDescription className="text-zinc-500 text-[11px] font-mono mt-1">
                        Deploy this snippet to your main website&apos;s &lt;head&gt; tag to track affiliates.
                    </CardDescription>
                </div>
                <CopyButton
                    text={trackingSnippetCode}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500/50"
                />
            </CardHeader>
            <CardContent className="pt-6">
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-4 shadow-inner max-h-64 overflow-y-auto font-mono text-[11px] text-zinc-400 whitespace-pre">
                    {trackingSnippetCode}
                </div>
                <div className="mt-4 p-3 bg-zinc-950/50 border border-zinc-800/80 rounded-md">
                    <h4 className="text-sm font-semibold text-zinc-300 flex items-center gap-2 mb-2">
                        <Code className="w-4 h-4 text-emerald-500" /> How It Works
                    </h4>
                    <p className="text-xs text-zinc-400 mb-2">
                        This snippet provides lightning fast, native URL tracking. It requires ZERO external scripts or dependencies.
                        It safely extracts your affiliate payload from the URL (`?via=CODE`) and automatically injects `client_reference_id` into Stripe Checkout Buttons/Links and `custom` / `custom_id` into PayPal Payment Links and Forms.
                        It also pings the central system to record link clicks per referral tag.
                    </p>
                    <p className="text-xs text-zinc-400 mb-3">
                        It persists the referral ID natively in Local Storage for up to 30 days to guarantee attribution even across dropped cart sessions.
                    </p>
                    <div className="border-t border-zinc-800/80 pt-3 mt-3">
                        <p className="text-[11px] font-semibold text-sky-400 uppercase tracking-wider mb-1.5">
                            Using PayPal JS SDK (Smart Buttons)?
                        </p>
                        <p className="text-[11px] text-zinc-400 mb-2">
                            Pass <code className="text-zinc-200">window.AffiliateTracker?.getCustomId()</code> in <code className="text-zinc-200">createOrder</code> (or call <code className="text-zinc-200">trackPayPalOrder(data.orderID)</code> in <code className="text-zinc-200">onApprove</code>):
                        </p>
                        <pre className="bg-zinc-950 border border-zinc-800 rounded p-2.5 text-[10px] font-mono text-zinc-300 overflow-x-auto">{`createOrder: (data, actions) => actions.order.create({
  purchase_units: [{
    amount: { value: "49.00" },
    custom_id: window.AffiliateTracker?.getCustomId() || undefined
  }]
}),
onApprove: async (data, actions) => {
  await actions.order.capture();
  window.AffiliateTracker?.trackPayPalOrder(data.orderID);
}`}</pre>
                    </div>
                </div>
            </CardContent>
        </Card>
        </motion.div>
    );
}
