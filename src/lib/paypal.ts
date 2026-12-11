import { verifyAndPromptRevenueUpgrade } from '@/lib/limits';

export type PayPalMode = 'sandbox' | 'live';

export interface PayPalIntegrationConfig {
    client_id: string;
    client_secret: string;
    webhook_id?: string | null;
    mode?: PayPalMode;
    connected_at?: string;
}

export interface PayPalConversionInput {
    supabase: any;
    org: {
        id: string;
        owner_id?: string | null;
    };
    chargeId: string;
    orderId?: string | null;
    subscriptionId?: string | null;
    payerId?: string | null;
    customerEmail?: string | null;
    amount: number;
    currency?: string | null;
    rawRefCode?: string | null;
    isSubscription?: boolean;
}

export function getPayPalBaseUrl(mode: PayPalMode = 'live'): string {
    return mode === 'sandbox'
        ? 'https://api-m.sandbox.paypal.com'
        : 'https://api-m.paypal.com';
}

/**
 * Obtains an OAuth2 access token from PayPal REST API using client credentials.
 */
export async function getPayPalAccessToken(
    clientId: string,
    clientSecret: string,
    mode: PayPalMode = 'live'
): Promise<{ accessToken?: string; appId?: string; error?: string }> {
    const baseUrl = getPayPalBaseUrl(mode);
    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    try {
        const res = await fetch(`${baseUrl}/v1/oauth2/token`, {
            method: 'POST',
            headers: {
                Authorization: `Basic ${auth}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: 'grant_type=client_credentials',
            cache: 'no-store',
        });

        const data = await res.json();
        if (!res.ok || !data.access_token) {
            return {
                error: data.error_description || data.error || 'Failed to authenticate with PayPal API',
            };
        }

        return { accessToken: data.access_token, appId: data.app_id };
    } catch (err: any) {
        return { error: err?.message || 'Network error connecting to PayPal' };
    }
}

/**
 * Verifies a PayPal webhook event signature via PayPal's official verification endpoint.
 */
export async function verifyPayPalWebhookSignature(params: {
    mode: PayPalMode;
    accessToken: string;
    webhookId: string;
    headers: Headers;
    event: any;
}): Promise<boolean> {
    const { mode, accessToken, webhookId, headers, event } = params;
    const baseUrl = getPayPalBaseUrl(mode);

    const authAlgo = headers.get('paypal-auth-algo');
    const certUrl = headers.get('paypal-cert-url');
    const transmissionId = headers.get('paypal-transmission-id');
    const transmissionSig = headers.get('paypal-transmission-sig');
    const transmissionTime = headers.get('paypal-transmission-time');

    if (!authAlgo || !certUrl || !transmissionId || !transmissionSig || !transmissionTime) {
        return false;
    }

    try {
        const res = await fetch(`${baseUrl}/v1/notifications/verify-webhook-signature`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                auth_algo: authAlgo,
                cert_url: certUrl,
                transmission_id: transmissionId,
                transmission_sig: transmissionSig,
                transmission_time: transmissionTime,
                webhook_id: webhookId,
                webhook_event: event,
            }),
            cache: 'no-store',
        });

        if (!res.ok) return false;
        const data = await res.json();
        return data.verification_status === 'SUCCESS';
    } catch {
        return false;
    }
}

export async function fetchPayPalOrder(
    mode: PayPalMode,
    accessToken: string,
    orderId: string
): Promise<any | null> {
    if (!orderId) return null;
    try {
        const res = await fetch(`${getPayPalBaseUrl(mode)}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            cache: 'no-store',
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

export async function fetchPayPalSubscription(
    mode: PayPalMode,
    accessToken: string,
    subscriptionId: string
): Promise<any | null> {
    if (!subscriptionId) return null;
    try {
        const res = await fetch(`${getPayPalBaseUrl(mode)}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            cache: 'no-store',
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

/**
 * Parses tracking payload formats:
 * - "refCode---tag---affiliateId"
 * - "refCode+tag"
 * - "refCode"
 */
export function parseTrackingPayload(rawRefCode?: string | null): {
    refCode: string | null;
    trackingTag: string | null;
    explicitAffiliateId: string | null;
} {
    if (!rawRefCode || typeof rawRefCode !== 'string') {
        return { refCode: null, trackingTag: null, explicitAffiliateId: null };
    }

    const trimmed = rawRefCode.trim();
    if (!trimmed) {
        return { refCode: null, trackingTag: null, explicitAffiliateId: null };
    }

    if (trimmed.includes('---')) {
        const parts = trimmed.split('---');
        return {
            refCode: parts[0]?.trim() || null,
            trackingTag: parts[1]?.trim() || null,
            explicitAffiliateId: parts[2]?.trim() || null,
        };
    }

    const normalized = trimmed.replace(/ /g, '+');
    if (normalized.includes('+')) {
        const [code, ...rest] = normalized.split('+');
        return {
            refCode: code?.trim() || null,
            trackingTag: rest.join('+').trim() || null,
            explicitAffiliateId: null,
        };
    }

    return {
        refCode: trimmed,
        trackingTag: null,
        explicitAffiliateId: null,
    };
}

/**
 * Resolves organization for incoming webhook/tracking requests using explicit orgId or domain headers.
 */
export async function resolveOrgForPayPal(
    supabase: any,
    req: Request,
    explicitOrgId?: string | null
) {
    let resolvedOrgId: string | null = explicitOrgId || null;

    if (!resolvedOrgId) {
        const rawHost =
            req.headers.get('x-mango-tenant-host') ||
            req.headers.get('x-forwarded-host') ||
            req.headers.get('host') ||
            '';
        const primaryHost = rawHost.split(',')[0].trim();
        const hostname = primaryHost.split(':')[0].toLowerCase();

        if (
            hostname &&
            hostname !== 'partners.affiliatemango.com' &&
            !hostname.includes('localhost') &&
            !hostname.includes('127.0.0.1') &&
            hostname !== 'dashboard.affiliatemango.com' &&
            hostname !== 'admin.affiliatemango.com'
        ) {
            const possibleSlug = hostname.replace('.affiliatemango.com', '');
            const parts = hostname.split('.');
            const rootDomain = parts.length > 2 ? parts.slice(-2).join('.') : hostname;

            const { data: orgByDomain } = await supabase
                .from('organizations')
                .select('id')
                .or(
                    `custom_domain.ilike.%${rootDomain}%,app_url.ilike.%${rootDomain}%,custom_domain.ilike.${hostname},app_url.ilike.${hostname},app_url.ilike.${possibleSlug}`
                )
                .limit(1);

            if (orgByDomain && orgByDomain.length > 0) {
                resolvedOrgId = orgByDomain[0].id;
            }
        }
    }

    let orgQuery = supabase
        .from('organizations')
        .select('id, owner_id, integrations_config, app_url');

    if (resolvedOrgId) {
        orgQuery = orgQuery.eq('id', resolvedOrgId);
    } else {
        orgQuery = orgQuery.limit(1);
    }

    const { data: org } = await orgQuery.maybeSingle();
    return org || null;
}

/**
 * Idempotently attributes and records a PayPal conversion into referrals & commissions.
 */
export async function processPayPalConversion(input: PayPalConversionInput): Promise<{
    processed: boolean;
    duplicate?: boolean;
    message: string;
    commissionAmount?: number;
    affiliateId?: string;
}> {
    const {
        supabase,
        org,
        chargeId,
        orderId,
        subscriptionId,
        payerId,
        customerEmail: rawCustomerEmail,
        amount,
        rawRefCode,
        isSubscription,
    } = input;

    if (!chargeId) {
        return { processed: false, message: 'Missing PayPal transaction/charge ID' };
    }

    // 1. Idempotency check by external_charge_id (and orderId if same capture/order retried)
    const { data: existingComm } = await supabase
        .from('commissions')
        .select('id')
        .eq('org_id', org.id)
        .eq('external_charge_id', chargeId)
        .limit(1)
        .maybeSingle();

    if (existingComm) {
        return { processed: true, duplicate: true, message: 'PayPal transaction already recorded' };
    }

    const customerEmail =
        rawCustomerEmail?.trim() ||
        `unknown_${orderId || chargeId}@paypal.com`;

    // 2. Resolve Affiliate
    const { refCode, trackingTag, explicitAffiliateId } = parseTrackingPayload(rawRefCode);
    let matchedAffiliate: any = null;

    if (explicitAffiliateId) {
        const { data: aff } = await supabase
            .from('affiliates')
            .select('id, campaign_id, total_commission')
            .eq('org_id', org.id)
            .eq('id', explicitAffiliateId)
            .maybeSingle();
        if (aff) matchedAffiliate = aff;
    }

    if (!matchedAffiliate && refCode) {
        const { data: affExact } = await supabase
            .from('affiliates')
            .select('id, campaign_id, total_commission')
            .eq('org_id', org.id)
            .eq('referral_code', refCode)
            .maybeSingle();

        if (affExact) {
            matchedAffiliate = affExact;
        } else {
            const { data: affIlike } = await supabase
                .from('affiliates')
                .select('id, campaign_id, total_commission')
                .eq('org_id', org.id)
                .ilike('referral_code', refCode)
                .maybeSingle();
            if (affIlike) matchedAffiliate = affIlike;
        }
    }

    // Fallback for recurring PayPal subscription renewals or repeat customers
    const externalCustomerId = subscriptionId || payerId || null;

    if (!matchedAffiliate && externalCustomerId) {
        const { data: existingRefByExt } = await supabase
            .from('referrals')
            .select('affiliate_id')
            .eq('org_id', org.id)
            .eq('external_customer_id', externalCustomerId)
            .limit(1)
            .maybeSingle();

        if (existingRefByExt?.affiliate_id) {
            const { data: aff } = await supabase
                .from('affiliates')
                .select('id, campaign_id, total_commission')
                .eq('id', existingRefByExt.affiliate_id)
                .maybeSingle();
            if (aff) matchedAffiliate = aff;
        }
    }

    if (!matchedAffiliate && rawCustomerEmail) {
        const { data: existingRefByEmail } = await supabase
            .from('referrals')
            .select('affiliate_id')
            .eq('org_id', org.id)
            .ilike('customer_email', rawCustomerEmail.trim())
            .limit(1)
            .maybeSingle();

        if (existingRefByEmail?.affiliate_id) {
            const { data: aff } = await supabase
                .from('affiliates')
                .select('id, campaign_id, total_commission')
                .eq('id', existingRefByEmail.affiliate_id)
                .maybeSingle();
            if (aff) matchedAffiliate = aff;
        }
    }

    if (!matchedAffiliate) {
        return {
            processed: false,
            message: 'No affiliate attribution matched (organic PayPal sale)',
        };
    }

    // 3. Calculate Commission
    const { data: campaign } = matchedAffiliate.campaign_id
        ? await supabase
              .from('campaigns')
              .select('default_commission_percent')
              .eq('id', matchedAffiliate.campaign_id)
              .maybeSingle()
        : { data: null };

    const commissionRate = campaign?.default_commission_percent ?? 20;
    const numericAmount = Number(amount) || 0;
    const commissionAmount = Math.round(numericAmount * (commissionRate / 100) * 100) / 100;

    // 4. Find or create Referral
    let referralData: any = null;
    try {
        const { data: existingRef } = await supabase
            .from('referrals')
            .select('id')
            .eq('org_id', org.id)
            .eq('customer_email', customerEmail)
            .eq('affiliate_id', matchedAffiliate.id)
            .limit(1)
            .maybeSingle();

        if (existingRef) {
            referralData = existingRef;
            // Ensure integration_source & external_customer_id are populated if missing
            if (externalCustomerId) {
                await supabase
                    .from('referrals')
                    .update({
                        integration_source: 'paypal',
                        external_customer_id: externalCustomerId,
                    })
                    .eq('id', existingRef.id);
            }
        } else {
            const { data: newRef, error: refErr } = await supabase
                .from('referrals')
                .insert({
                    org_id: org.id,
                    affiliate_id: matchedAffiliate.id,
                    customer_email: customerEmail,
                    integration_source: 'paypal',
                    external_customer_id: externalCustomerId,
                    status: isSubscription ? 'active' : 'active',
                    sub_id: trackingTag && trackingTag !== 'default' ? trackingTag : null,
                    created_at: new Date().toISOString(),
                })
                .select('id')
                .single();

            if (refErr) {
                console.error('[paypal] Failed to create referral:', refErr.message);
            } else {
                referralData = newRef;
            }
        }
    } catch (e) {
        console.error('[paypal] Exception fetching/creating referral:', e);
    }

    // 5. Create Commission Record
    const { error: commErr } = await supabase.from('commissions').insert({
        org_id: org.id,
        affiliate_id: matchedAffiliate.id,
        referral_id: referralData?.id || null,
        customer_email: customerEmail,
        revenue: numericAmount,
        commission_amount: commissionAmount,
        amount: commissionAmount,
        integration_source: 'paypal',
        external_charge_id: chargeId,
        status: 'pending',
        sub_id: trackingTag && trackingTag !== 'default' ? trackingTag : null,
        created_at: new Date().toISOString(),
    });

    if (commErr) {
        console.error('[paypal] Failed to create commission:', commErr.message);
        throw new Error(commErr.message);
    }

    // 6. Update Affiliate Total Commission
    await supabase
        .from('affiliates')
        .update({
            total_commission: (Number(matchedAffiliate.total_commission) || 0) + commissionAmount,
        })
        .eq('id', matchedAffiliate.id);

    console.log(
        `[paypal] ✓ Commission $${commissionAmount} created for affiliate ${matchedAffiliate.id} (charge: ${chargeId})`
    );

    // 7. Send Notification Emails (Affiliate + Admin)
    try {
        const { data: affiliateData } = await supabase
            .from('affiliates')
            .select('name, email, org_id')
            .eq('id', matchedAffiliate.id)
            .single();

        let adminEmail: string | undefined;
        if (org.owner_id) {
            const { data: adminUser } = await supabase.auth.admin.getUserById(org.owner_id);
            if (adminUser?.user?.email) adminEmail = adminUser.user.email;
        }

        const { dispatchEmail } = await import('@/lib/email');
        const { NEW_COMMISSION_TEMPLATE } = await import('@/lib/email-templates');
        const affiliateFirstName = affiliateData?.name?.split(' ')[0] || 'Partner';

        if (affiliateData?.email) {
            await dispatchEmail(org.id, {
                to: affiliateData.email,
                subject: 'New Commission Earned! 💰',
                html: NEW_COMMISSION_TEMPLATE(
                    affiliateFirstName,
                    commissionAmount.toFixed(2),
                    customerEmail
                ),
                _rawHtmlOverride: true,
            } as any);
        }

        if (adminEmail) {
            const adminHtml = `
<!DOCTYPE html>
<html>
<body style="font-family: sans-serif; background: #f9fafb; padding: 20px;">
  <div style="background: white; border-radius: 8px; padding: 20px; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb;">
      <h2 style="color: #111827; margin-top: 0;">New Affiliate Sale (PayPal)! 🎉</h2>
      <p style="color: #4b5563;">A new PayPal sale was just tracked through your affiliate program.</p>
      <div style="background: #f3f4f6; padding: 15px; border-radius: 6px; margin: 20px 0;">
          <p style="margin: 5px 0;"><strong>Gateway:</strong> PayPal</p>
          <p style="margin: 5px 0;"><strong>Revenue:</strong> $${numericAmount.toFixed(2)}</p>
          <p style="margin: 5px 0;"><strong>Commission:</strong> $${commissionAmount.toFixed(2)}</p>
          <p style="margin: 5px 0;"><strong>Code/Tag:</strong> ${trackingTag || refCode || 'Direct'}</p>
          <p style="margin: 5px 0;"><strong>Customer:</strong> ${customerEmail}</p>
          <p style="margin: 5px 0;"><strong>Affiliate:</strong> ${affiliateFirstName} (${affiliateData?.email || 'Unknown'})</p>
      </div>
      <p style="color: #6b7280; font-size: 13px;">View the details in your SuperAdmin dashboard.</p>
  </div>
</body>
</html>`;
            await dispatchEmail(org.id, {
                to: adminEmail,
                subject: 'New Affiliate Sale Tracked (PayPal)',
                html: adminHtml,
                _rawHtmlOverride: true,
            } as any);
        }
    } catch (e) {
        console.error('[paypal] Failed to dispatch referral emails:', e);
    }

    verifyAndPromptRevenueUpgrade(org.id).catch((err) =>
        console.error('[paypal limits] error', err)
    );

    return {
        processed: true,
        message: 'PayPal commission recorded successfully',
        commissionAmount,
        affiliateId: matchedAffiliate.id,
    };
}
