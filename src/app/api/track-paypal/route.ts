import { NextRequest, NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import {
    fetchPayPalOrder,
    fetchPayPalSubscription,
    getPayPalAccessToken,
    PayPalIntegrationConfig,
    PayPalMode,
    processPayPalConversion,
    resolveOrgForPayPal,
} from '@/lib/paypal';

export const runtime = 'nodejs';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
    return NextResponse.json({}, { headers: corsHeaders });
}

function getAdminClient() {
    return createSupabaseClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
}

/**
 * Verifies a completed PayPal Order or Subscription directly with PayPal REST API
 * and attributes the conversion to the referred affiliate (idempotent with PayPal webhooks).
 */
export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const { orgId, orderId, subscriptionId, code, customerEmail: passedEmail } = body || {};

        if (!orderId && !subscriptionId) {
            return NextResponse.json(
                { success: false, error: 'orderId or subscriptionId is required' },
                { status: 400, headers: corsHeaders }
            );
        }

        const supabase = getAdminClient();
        const org = await resolveOrgForPayPal(supabase, req, orgId || null);

        if (!org) {
            return NextResponse.json(
                { success: false, error: 'Organization not found' },
                { status: 404, headers: corsHeaders }
            );
        }

        const paypalConfig = (org.integrations_config?.paypal || null) as PayPalIntegrationConfig | null;
        if (!paypalConfig?.client_id || !paypalConfig?.client_secret) {
            return NextResponse.json(
                { success: false, error: 'PayPal integration not configured' },
                { status: 400, headers: corsHeaders }
            );
        }

        const mode: PayPalMode = paypalConfig.mode === 'sandbox' ? 'sandbox' : 'live';
        const { accessToken, error: tokenErr } = await getPayPalAccessToken(
            paypalConfig.client_id,
            paypalConfig.client_secret,
            mode
        );

        if (!accessToken) {
            return NextResponse.json(
                { success: false, error: tokenErr || 'Failed to authenticate with PayPal' },
                { status: 500, headers: corsHeaders }
            );
        }

        if (orderId) {
            const order = await fetchPayPalOrder(mode, accessToken, orderId);
            if (!order) {
                return NextResponse.json(
                    { success: false, error: 'PayPal order not found' },
                    { status: 404, headers: corsHeaders }
                );
            }

            const unit = order.purchase_units?.[0];
            const capture = unit?.payments?.captures?.[0];
            const isCompleted = order.status === 'COMPLETED' || capture?.status === 'COMPLETED';

            if (!isCompleted) {
                return NextResponse.json(
                    { success: false, error: `PayPal order status is ${order.status}` },
                    { status: 400, headers: corsHeaders }
                );
            }

            const chargeId = capture?.id || order.id;
            const amount = parseFloat(capture?.amount?.value || unit?.amount?.value || '0');
            const currency = capture?.amount?.currency_code || unit?.amount?.currency_code || 'USD';
            const customId = capture?.custom_id || unit?.custom_id || unit?.reference_id || code || null;
            const customerEmail = order.payer?.email_address || passedEmail || null;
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

            return NextResponse.json({ success: true, ...result }, { headers: corsHeaders });
        }

        // Subscription verification
        const sub = await fetchPayPalSubscription(mode, accessToken, subscriptionId);
        if (!sub) {
            return NextResponse.json(
                { success: false, error: 'PayPal subscription not found' },
                { status: 404, headers: corsHeaders }
            );
        }

        if (sub.status !== 'ACTIVE' && sub.status !== 'APPROVED') {
            return NextResponse.json(
                { success: false, error: `PayPal subscription status is ${sub.status}` },
                { status: 400, headers: corsHeaders }
            );
        }

        const lastPayment = sub.billing_info?.last_payment;
        const amount = parseFloat(lastPayment?.amount?.value || '0');
        const result = await processPayPalConversion({
            supabase,
            org,
            chargeId: `${sub.id}_initial`,
            subscriptionId: sub.id,
            payerId: sub.subscriber?.payer_id || null,
            customerEmail: sub.subscriber?.email_address || passedEmail || null,
            amount,
            currency: lastPayment?.amount?.currency_code || 'USD',
            rawRefCode: sub.custom_id || code || null,
            isSubscription: true,
        });

        return NextResponse.json({ success: true, ...result }, { headers: corsHeaders });
    } catch (err: any) {
        console.error('[track-paypal] Error:', err?.message || err);
        return NextResponse.json(
            { success: false, error: err?.message || 'Internal Server Error' },
            { status: 500, headers: corsHeaders }
        );
    }
}
