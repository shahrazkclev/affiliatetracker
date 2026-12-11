import { NextRequest, NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import {
    fetchPayPalOrder,
    fetchPayPalSubscription,
    getPayPalAccessToken,
    getPayPalBaseUrl,
    PayPalIntegrationConfig,
    PayPalMode,
    processPayPalConversion,
    resolveOrgForPayPal,
    verifyPayPalWebhookSignature,
} from '@/lib/paypal';

export const runtime = 'nodejs';

function getAdminClient() {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
    const supabaseServiceKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
    return createSupabaseClient(supabaseUrl, supabaseServiceKey);
}

async function fetchPayPalCapture(
    mode: PayPalMode,
    accessToken: string,
    captureId: string
): Promise<any | null> {
    if (!captureId) return null;
    try {
        const res = await fetch(
            `${getPayPalBaseUrl(mode)}/v2/payments/captures/${encodeURIComponent(captureId)}`,
            {
                headers: { Authorization: `Bearer ${accessToken}` },
                cache: 'no-store',
            }
        );
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

export async function POST(req: NextRequest) {
    const rawBody = await req.text();

    let event: any;
    try {
        event = JSON.parse(rawBody);
    } catch {
        return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const explicitOrgId = req.nextUrl.searchParams.get('orgId');
    const supabase = getAdminClient();
    const org = await resolveOrgForPayPal(supabase, req, explicitOrgId);

    if (!org) {
        console.error('[paypal-webhook] Organization not found');
        return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
    }

    const paypalConfig = (org.integrations_config?.paypal || null) as PayPalIntegrationConfig | null;
    if (!paypalConfig?.client_id || !paypalConfig?.client_secret) {
        console.error('[paypal-webhook] PayPal is not configured for org:', org.id);
        return NextResponse.json({ error: 'PayPal not configured' }, { status: 400 });
    }

    const mode: PayPalMode = paypalConfig.mode === 'sandbox' ? 'sandbox' : 'live';
    const { accessToken, error: tokenErr } = await getPayPalAccessToken(
        paypalConfig.client_id,
        paypalConfig.client_secret,
        mode
    );

    if (!accessToken) {
        console.error('[paypal-webhook] Failed to obtain PayPal access token:', tokenErr);
        return NextResponse.json({ error: 'PayPal authentication failed' }, { status: 500 });
    }

    // Verify PayPal Webhook Signature if webhook_id is configured
    if (paypalConfig.webhook_id) {
        const isValid = await verifyPayPalWebhookSignature({
            mode,
            accessToken,
            webhookId: paypalConfig.webhook_id,
            headers: req.headers,
            event,
        });

        if (!isValid) {
            console.error('[paypal-webhook] Invalid webhook signature for org:', org.id);
            return NextResponse.json({ error: 'Invalid PayPal signature' }, { status: 400 });
        }
    }

    const eventType = event?.event_type as string;
    const resource = event?.resource || {};

    console.log(`[paypal-webhook] Received: ${eventType} (org: ${org.id})`);

    try {
        switch (eventType) {
            case 'PAYMENT.CAPTURE.COMPLETED': {
                let capture = resource;
                if (!paypalConfig.webhook_id && resource.id) {
                    // Without a webhook_id, verify capture directly against PayPal REST API
                    const liveCapture = await fetchPayPalCapture(mode, accessToken, resource.id);
                    if (!liveCapture || liveCapture.status !== 'COMPLETED') {
                        return NextResponse.json({ error: 'Unverified PayPal capture' }, { status: 400 });
                    }
                    capture = liveCapture;
                }

                const orderId = capture?.supplementary_data?.related_ids?.order_id || null;
                let customId: string | null = capture?.custom_id || capture?.invoice_id || null;
                let customerEmail: string | null = capture?.payer?.email_address || null;
                let payerId: string | null = capture?.payer?.payer_id || null;
                let amount = parseFloat(capture?.amount?.value || '0');
                const currency = capture?.amount?.currency_code || 'USD';

                // PayPal capture webhooks frequently omit payer email; fetch parent order if needed
                if (orderId && (!customId || !customerEmail)) {
                    const order = await fetchPayPalOrder(mode, accessToken, orderId);
                    if (order) {
                        const unit = order.purchase_units?.[0];
                        customId = customId || unit?.custom_id || unit?.reference_id || null;
                        customerEmail = customerEmail || order.payer?.email_address || null;
                        payerId = payerId || order.payer?.payer_id || null;
                        if (!amount && unit?.amount?.value) {
                            amount = parseFloat(unit.amount.value);
                        }
                    }
                }

                const result = await processPayPalConversion({
                    supabase,
                    org,
                    chargeId: capture.id,
                    orderId,
                    payerId,
                    customerEmail,
                    amount,
                    currency,
                    rawRefCode: customId,
                    isSubscription: false,
                });

                return NextResponse.json({ received: true, ...result });
            }

            case 'CHECKOUT.ORDER.COMPLETED': {
                let order = resource;
                if (!paypalConfig.webhook_id && resource.id) {
                    const liveOrder = await fetchPayPalOrder(mode, accessToken, resource.id);
                    if (!liveOrder || liveOrder.status !== 'COMPLETED') {
                        return NextResponse.json({ error: 'Unverified PayPal order' }, { status: 400 });
                    }
                    order = liveOrder;
                }

                const unit = order.purchase_units?.[0];
                const capture = unit?.payments?.captures?.[0];
                // Only record if captured/completed; use capture.id when present so it deduplicates with PAYMENT.CAPTURE.COMPLETED
                const chargeId = capture?.id || order.id;
                const amount = parseFloat(capture?.amount?.value || unit?.amount?.value || '0');
                const currency = capture?.amount?.currency_code || unit?.amount?.currency_code || 'USD';
                const customId = capture?.custom_id || unit?.custom_id || unit?.reference_id || null;
                const customerEmail = order.payer?.email_address || null;
                const payerId = order.payer?.payer_id || null;

                const result = await processPayPalConversion({
                    supabase,
                    org,
                    chargeId,
                    orderId: order.id,
                    payerId,
                    customerEmail,
                    amount,
                    currency,
                    rawRefCode: customId,
                    isSubscription: false,
                });

                return NextResponse.json({ received: true, ...result });
            }

            case 'PAYMENT.SALE.COMPLETED': {
                const subscriptionId = resource.billing_agreement_id || null;
                let customId: string | null = resource.custom || resource.custom_id || null;
                let customerEmail: string | null = resource.payer?.payer_info?.email || null;
                let payerId: string | null = resource.payer?.payer_info?.payer_id || null;
                const amount = parseFloat(resource.amount?.total || resource.amount?.value || '0');
                const currency = resource.amount?.currency || resource.amount?.currency_code || 'USD';

                // For PayPal Subscriptions, fetch subscription details to get custom_id & subscriber email
                if (subscriptionId) {
                    const sub = await fetchPayPalSubscription(mode, accessToken, subscriptionId);
                    if (sub) {
                        customId = customId || sub.custom_id || null;
                        customerEmail = customerEmail || sub.subscriber?.email_address || null;
                        payerId = payerId || sub.subscriber?.payer_id || null;
                    } else if (!paypalConfig.webhook_id) {
                        return NextResponse.json({ error: 'Unverified PayPal sale' }, { status: 400 });
                    }
                } else if (!paypalConfig.webhook_id) {
                    return NextResponse.json(
                        { error: 'Webhook ID required to verify non-subscription sale' },
                        { status: 400 }
                    );
                }

                const result = await processPayPalConversion({
                    supabase,
                    org,
                    chargeId: resource.id,
                    subscriptionId,
                    payerId,
                    customerEmail,
                    amount,
                    currency,
                    rawRefCode: customId,
                    isSubscription: !!subscriptionId,
                });

                return NextResponse.json({ received: true, ...result });
            }

            case 'BILLING.SUBSCRIPTION.ACTIVATED': {
                let sub = resource;
                if (!paypalConfig.webhook_id && resource.id) {
                    const liveSub = await fetchPayPalSubscription(mode, accessToken, resource.id);
                    if (!liveSub || liveSub.status !== 'ACTIVE') {
                        return NextResponse.json({ error: 'Unverified PayPal subscription' }, { status: 400 });
                    }
                    sub = liveSub;
                }

                const lastPayment = sub.billing_info?.last_payment;
                const amount = parseFloat(lastPayment?.amount?.value || '0');
                if (amount <= 0) {
                    // Subscription activated with free trial or initial charge arrives via PAYMENT.SALE.COMPLETED
                    return NextResponse.json({
                        received: true,
                        processed: false,
                        message: 'Subscription activated without immediate charge; waiting for PAYMENT.SALE.COMPLETED',
                    });
                }

                const result = await processPayPalConversion({
                    supabase,
                    org,
                    chargeId: `${sub.id}_initial`,
                    subscriptionId: sub.id,
                    payerId: sub.subscriber?.payer_id || null,
                    customerEmail: sub.subscriber?.email_address || null,
                    amount,
                    currency: lastPayment?.amount?.currency_code || 'USD',
                    rawRefCode: sub.custom_id || null,
                    isSubscription: true,
                });

                return NextResponse.json({ received: true, ...result });
            }

            default:
                return NextResponse.json({ received: true, ignored: eventType });
        }
    } catch (err: any) {
        console.error(`[paypal-webhook] Handler error for ${eventType}:`, err?.message || err);
        return NextResponse.json({ error: 'Handler failed' }, { status: 500 });
    }
}
