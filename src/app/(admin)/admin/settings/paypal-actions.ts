'use server';

import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';
import {
    getPayPalAccessToken,
    getPayPalBaseUrl,
    PayPalIntegrationConfig,
    PayPalMode,
} from '@/lib/paypal';

async function getAdminOrg() {
    const supabase = await createClient();
    const {
        data: { user },
    } = await supabase.auth.getUser();

    let orgId: string | null = null;
    if (user?.id) {
        const { data: teamMembership } = await supabase
            .from('team_members')
            .select('org_id')
            .eq('user_id', user.id)
            .maybeSingle();

        if (teamMembership?.org_id) {
            orgId = teamMembership.org_id;
        } else {
            const { data: ownedOrg } = await supabase
                .from('organizations')
                .select('id')
                .eq('owner_id', user.id)
                .maybeSingle();
            if (ownedOrg?.id) orgId = ownedOrg.id;
        }
    }

    let query = supabase
        .from('organizations')
        .select('id, app_url, integrations_config');

    if (orgId) {
        query = query.eq('id', orgId);
    } else {
        query = query.limit(1);
    }

    const { data: org } = await query.maybeSingle();
    return { supabase, org };
}

export async function savePayPalConnection(formData: FormData) {
    const clientId = (formData.get('paypal_client_id') as string)?.trim();
    const clientSecretInput = (formData.get('paypal_client_secret') as string)?.trim();
    const modeRaw = (formData.get('paypal_mode') as string)?.trim().toLowerCase();
    const manualWebhookId = (formData.get('paypal_webhook_id') as string)?.trim() || null;
    const appUrl = (formData.get('app_url') as string)?.trim().replace(/\/$/, '');

    const mode: PayPalMode = modeRaw === 'sandbox' ? 'sandbox' : 'live';

    const { supabase, org } = await getAdminOrg();
    if (!org) return { success: false, error: 'Organization not found.' };

    const existingConfig = (org.integrations_config || {}) as Record<string, any>;
    const existingPayPal = (existingConfig.paypal || {}) as Partial<PayPalIntegrationConfig>;

    const effectiveClientId = clientId || existingPayPal.client_id;
    const effectiveClientSecret = clientSecretInput || existingPayPal.client_secret;

    if (!effectiveClientId || !effectiveClientSecret) {
        return { success: false, error: 'PayPal Client ID and Client Secret are required.' };
    }

    if (!appUrl?.startsWith('http')) {
        return { success: false, error: 'App URL must be a full URL (https://...)' };
    }

    // 1. Verify credentials with PayPal OAuth2
    const { accessToken, error: authErr } = await getPayPalAccessToken(
        effectiveClientId,
        effectiveClientSecret,
        mode
    );

    if (!accessToken) {
        return { success: false, error: authErr || 'Invalid PayPal credentials.' };
    }

    const baseUrl = getPayPalBaseUrl(mode);
    const webhookUrl = `${appUrl}/api/webhooks/paypal?orgId=${org.id}`;
    let webhookId: string | null = manualWebhookId;

    // 2. Auto-register webhook if manual Webhook ID was not provided
    if (!webhookId) {
        // Delete previous PayPal webhook if rotating credentials/URL
        if (existingPayPal.webhook_id) {
            await fetch(`${baseUrl}/v1/notifications/webhooks/${existingPayPal.webhook_id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${accessToken}` },
            }).catch(() => {});
        }

        const whRes = await fetch(`${baseUrl}/v1/notifications/webhooks`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                url: webhookUrl,
                event_types: [
                    { name: 'PAYMENT.CAPTURE.COMPLETED' },
                    { name: 'CHECKOUT.ORDER.COMPLETED' },
                    { name: 'PAYMENT.SALE.COMPLETED' },
                    { name: 'BILLING.SUBSCRIPTION.ACTIVATED' },
                ],
            }),
        });

        if (whRes.ok) {
            const wh = await whRes.json();
            webhookId = wh.id || null;
        } else {
            // If webhook URL already exists on PayPal, look it up in existing webhooks
            const listRes = await fetch(`${baseUrl}/v1/notifications/webhooks`, {
                headers: { Authorization: `Bearer ${accessToken}` },
                cache: 'no-store',
            }).catch(() => null);

            if (listRes?.ok) {
                const listData = await listRes.json();
                const matched = (listData.webhooks || []).find(
                    (w: any) => w.url === webhookUrl || w.url === `${appUrl}/api/webhooks/paypal`
                );
                if (matched?.id) webhookId = matched.id;
            }
        }
    }

    // 3. Persist in organizations.integrations_config.paypal
    const nextIntegrationsConfig = {
        ...existingConfig,
        paypal: {
            client_id: effectiveClientId,
            client_secret: effectiveClientSecret,
            webhook_id: webhookId,
            mode,
            connected_at: new Date().toISOString(),
        } satisfies PayPalIntegrationConfig,
    };

    const { error: updateErr } = await supabase
        .from('organizations')
        .update({
            integrations_config: nextIntegrationsConfig,
            ...(org.app_url ? {} : { app_url: appUrl }),
        })
        .eq('id', org.id);

    if (updateErr) {
        return { success: false, error: updateErr.message };
    }

    revalidatePath('/admin/settings');
    revalidatePath('/admin');

    return {
        success: true,
        webhookUrl,
        webhookRegistered: !!webhookId,
        message: webhookId
            ? `PayPal connected (${mode}) — Webhook registered at ${webhookUrl}`
            : `PayPal credentials saved (${mode}). Note: PayPal webhook auto-registration requires a public HTTPS URL; you can paste a Webhook ID manually once deployed.`,
    };
}

export async function disconnectPayPal() {
    const { supabase, org } = await getAdminOrg();
    if (!org) return { success: false, error: 'Organization not found' };

    const existingConfig = (org.integrations_config || {}) as Record<string, any>;
    const paypal = existingConfig.paypal as PayPalIntegrationConfig | undefined;

    if (paypal?.client_id && paypal?.client_secret && paypal?.webhook_id) {
        const mode: PayPalMode = paypal.mode === 'sandbox' ? 'sandbox' : 'live';
        const { accessToken } = await getPayPalAccessToken(
            paypal.client_id,
            paypal.client_secret,
            mode
        );
        if (accessToken) {
            await fetch(`${getPayPalBaseUrl(mode)}/v1/notifications/webhooks/${paypal.webhook_id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${accessToken}` },
            }).catch(() => {});
        }
    }

    const nextConfig = { ...existingConfig };
    delete nextConfig.paypal;

    const { error } = await supabase
        .from('organizations')
        .update({ integrations_config: nextConfig })
        .eq('id', org.id);

    if (error) return { success: false, error: error.message };

    revalidatePath('/admin/settings');
    revalidatePath('/admin');
    return { success: true };
}

export async function getPayPalStatus() {
    const { org } = await getAdminOrg();
    if (!org) return { connected: false, webhookId: null, appUrl: null };

    const paypal = (org.integrations_config?.paypal || null) as PayPalIntegrationConfig | null;
    const appUrl = org.app_url || null;

    if (!paypal?.client_id || !paypal?.client_secret) {
        return {
            connected: false,
            webhookId: null,
            webhookUrl: appUrl ? `${appUrl}/api/webhooks/paypal?orgId=${org.id}` : null,
            appUrl,
            orgId: org.id,
        };
    }

    const mode: PayPalMode = paypal.mode === 'sandbox' ? 'sandbox' : 'live';
    const { accessToken } = await getPayPalAccessToken(
        paypal.client_id,
        paypal.client_secret,
        mode
    );

    const maskedClientId =
        paypal.client_id.length > 10
            ? `${paypal.client_id.slice(0, 6)}...${paypal.client_id.slice(-4)}`
            : paypal.client_id;

    return {
        connected: !!accessToken,
        mode,
        clientIdMasked: maskedClientId,
        webhookId: paypal.webhook_id || null,
        webhookUrl: appUrl ? `${appUrl}/api/webhooks/paypal?orgId=${org.id}` : null,
        appUrl,
        orgId: org.id,
    };
}
