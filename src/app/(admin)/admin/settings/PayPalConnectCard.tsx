'use client';

import { useState, useEffect, useTransition, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
    Wallet,
    Plug,
    PlugZap,
    CircleCheck,
    CircleX,
    Loader2,
    Eye,
    EyeOff,
    Zap,
    Shield,
} from 'lucide-react';
import { savePayPalConnection, disconnectPayPal, getPayPalStatus } from './paypal-actions';
import { CopyButton } from '@/components/CopyButton';
import { motion } from 'framer-motion';

type PayPalStatus = {
    connected: boolean;
    mode?: 'live' | 'sandbox';
    clientIdMasked?: string;
    webhookId?: string | null;
    webhookUrl?: string | null;
    appUrl?: string | null;
    orgId?: string;
} | null;

export function PayPalConnectCard() {
    const [status, setStatus] = useState<PayPalStatus>(null);
    const [loading, setLoading] = useState(true);
    const [isPending, startTransition] = useTransition();

    const [clientIdInput, setClientIdInput] = useState('');
    const [secretInput, setSecretInput] = useState('');
    const [webhookIdInput, setWebhookIdInput] = useState('');
    const [modeInput, setModeInput] = useState<'live' | 'sandbox'>('live');
    const [urlInput, setUrlInput] = useState('');
    const [showSecret, setShowSecret] = useState(false);
    const [connectMsg, setConnectMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const fetchStatus = useCallback(async () => {
        setLoading(true);
        const s = await getPayPalStatus();
        setStatus(s as PayPalStatus);

        if (s?.mode) setModeInput(s.mode);
        let defaultUrl = s?.appUrl;
        if (!defaultUrl) {
            if (typeof window !== 'undefined') {
                defaultUrl = window.location.origin;
            } else if (process.env.NEXT_PUBLIC_SITE_URL) {
                defaultUrl = process.env.NEXT_PUBLIC_SITE_URL;
            }
        }
        setUrlInput(defaultUrl || '');
        setLoading(false);
    }, []);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void fetchStatus();
    }, [fetchStatus]);

    async function handleConnect(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        setConnectMsg(null);
        const fd = new FormData(e.currentTarget);
        startTransition(async () => {
            const res = await savePayPalConnection(fd);
            if (res.success) {
                setConnectMsg({ ok: true, text: res.message || 'PayPal connected successfully!' });
                setClientIdInput('');
                setSecretInput('');
                setWebhookIdInput('');
                await fetchStatus();
            } else {
                setConnectMsg({ ok: false, text: res.error || 'Failed to connect PayPal' });
            }
        });
    }

    async function handleDisconnect() {
        if (!confirm('Are you sure? This will remove PayPal tracking credentials and delete the webhook.')) return;
        startTransition(async () => {
            const res = await disconnectPayPal();
            if (res.success) {
                setStatus({ connected: false, orgId: status?.orgId, appUrl: status?.appUrl });
                setConnectMsg({ ok: true, text: 'PayPal disconnected successfully.' });
            } else {
                setConnectMsg({ ok: false, text: res.error || 'Failed to disconnect' });
            }
        });
    }

    const effectiveWebhookUrl =
        status?.webhookUrl ||
        (urlInput && status?.orgId ? `${urlInput.replace(/\/$/, '')}/api/webhooks/paypal?orgId=${status.orgId}` : '');

    if (loading) {
        return (
            <Card className="bg-zinc-900 border-zinc-800/80 shadow-xl overflow-hidden">
                <CardContent className="pt-6 flex items-center gap-3 text-zinc-500">
                    <Loader2 className="w-4 h-4 animate-spin" /> Checking PayPal connection...
                </CardContent>
            </Card>
        );
    }

    const canSubmit = !isPending && (Boolean(clientIdInput && secretInput) || Boolean(status?.connected));

    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 200, damping: 20, delay: 0.05 }}
            className="w-full"
        >
            <Card className="bg-zinc-900 border-zinc-800/80 shadow-xl relative overflow-hidden group transition-all duration-300 hover:shadow-2xl hover:border-zinc-700/80">
                <div className="absolute inset-0 bg-gradient-to-br from-sky-500/5 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-700 pointer-events-none" />
                <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-sky-500/40 to-transparent" />
                <CardHeader className="pb-4 border-b border-zinc-800/50 relative z-10">
                    <CardTitle className="text-sm font-semibold text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                        <Wallet className="w-4 h-4 text-sky-400" />
                        PayPal Integration
                    </CardTitle>
                    <CardDescription className="text-zinc-500 text-[11px] font-mono mt-1">
                        Connect PayPal REST API to track PayPal Checkout &amp; Subscription commissions
                    </CardDescription>
                </CardHeader>
                <CardContent className="pt-5 space-y-5">
                    {/* Status Banner */}
                    <div
                        className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${
                            status?.connected
                                ? 'bg-emerald-950/40 border-emerald-500/20'
                                : 'bg-zinc-950 border-zinc-800'
                        }`}
                    >
                        {status?.connected ? (
                            <>
                                <CircleCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-semibold text-emerald-300">
                                        Connected {status.clientIdMasked ? `— ${status.clientIdMasked}` : ''}
                                        {status.mode && (
                                            <span
                                                className={`ml-2 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                                                    status.mode === 'live'
                                                        ? 'bg-emerald-500/20 text-emerald-400'
                                                        : 'bg-amber-500/20 text-amber-400'
                                                }`}
                                            >
                                                {status.mode}
                                            </span>
                                        )}
                                    </p>
                                    {status.webhookId && (
                                        <p className="text-[10px] font-mono text-zinc-500 truncate mt-0.5">
                                            Webhook ID: {status.webhookId}
                                        </p>
                                    )}
                                </div>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={handleDisconnect}
                                    disabled={isPending}
                                    className="text-red-400 border-red-500/30 hover:bg-red-950/50 hover:text-red-300 h-7 text-xs"
                                >
                                    {isPending ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                        <Plug className="w-3 h-3 mr-1" />
                                    )}
                                    Disconnect
                                </Button>
                            </>
                        ) : (
                            <>
                                <CircleX className="w-5 h-5 text-zinc-600 shrink-0" />
                                <p className="text-sm text-zinc-500">Not connected</p>
                            </>
                        )}
                    </div>

                    {/* Connect Form */}
                    <form onSubmit={handleConnect} className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="sm:col-span-2 space-y-1.5">
                                <Label className="text-zinc-400 text-xs uppercase tracking-wider font-semibold">
                                    PayPal Client ID
                                </Label>
                                <Input
                                    name="paypal_client_id"
                                    type="text"
                                    value={clientIdInput}
                                    onChange={(e) => setClientIdInput(e.target.value)}
                                    placeholder={status?.connected ? 'Leave blank to keep current Client ID' : 'AZDxjDScFp...'}
                                    className="bg-zinc-950 border-zinc-800 text-zinc-200 font-mono text-sm focus-visible:ring-sky-500/50"
                                />
                            </div>

                            <div className="space-y-1.5">
                                <Label className="text-zinc-400 text-xs uppercase tracking-wider font-semibold">
                                    Environment
                                </Label>
                                <select
                                    name="paypal_mode"
                                    value={modeInput}
                                    onChange={(e) => setModeInput(e.target.value as 'live' | 'sandbox')}
                                    className="w-full h-9 px-3 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm focus:outline-none focus:ring-1 focus:ring-sky-500/50"
                                >
                                    <option value="live">Live</option>
                                    <option value="sandbox">Sandbox</option>
                                </select>
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label className="text-zinc-400 text-xs uppercase tracking-wider font-semibold">
                                PayPal Client Secret
                            </Label>
                            <div className="relative">
                                <Input
                                    name="paypal_client_secret"
                                    type={showSecret ? 'text' : 'password'}
                                    value={secretInput}
                                    onChange={(e) => setSecretInput(e.target.value)}
                                    placeholder={status?.connected ? 'Leave blank to keep current secret' : 'EGnHDxD_qRpda...'}
                                    className="bg-zinc-950 border-zinc-800 text-zinc-200 font-mono text-sm pr-10 focus-visible:ring-sky-500/50"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowSecret((v) => !v)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-600 hover:text-zinc-400 transition-colors"
                                >
                                    {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label className="text-zinc-400 text-xs uppercase tracking-wider font-semibold">
                                Your App URL
                            </Label>
                            <Input
                                name="app_url"
                                type="url"
                                value={urlInput}
                                onChange={(e) => setUrlInput(e.target.value)}
                                placeholder="https://your-app.com"
                                className="bg-zinc-950 border-zinc-800 text-zinc-200 font-mono text-sm focus-visible:ring-sky-500/50"
                            />
                            {effectiveWebhookUrl && (
                                <div className="flex items-center justify-between gap-2 bg-zinc-950/70 border border-zinc-800/80 rounded-lg px-2.5 py-1.5">
                                    <p className="text-[10px] text-zinc-500 font-mono truncate">
                                        Webhook: {effectiveWebhookUrl}
                                    </p>
                                    <CopyButton text={effectiveWebhookUrl} />
                                </div>
                            )}
                        </div>

                        <div className="space-y-1.5">
                            <Label className="text-zinc-400 text-xs uppercase tracking-wider font-semibold">
                                Webhook ID <span className="text-zinc-600 font-normal normal-case">(optional — auto-registered if blank)</span>
                            </Label>
                            <Input
                                name="paypal_webhook_id"
                                type="text"
                                value={webhookIdInput}
                                onChange={(e) => setWebhookIdInput(e.target.value)}
                                placeholder="e.g. 5WH1234567890123A"
                                className="bg-zinc-950 border-zinc-800 text-zinc-200 font-mono text-sm focus-visible:ring-sky-500/50"
                            />
                        </div>

                        {connectMsg && (
                            <div
                                className={`flex items-start gap-2 text-xs px-3 py-2 rounded-lg border ${
                                    connectMsg.ok
                                        ? 'bg-emerald-950/30 border-emerald-500/20 text-emerald-400'
                                        : 'bg-red-950/30 border-red-500/20 text-red-400'
                                }`}
                            >
                                {connectMsg.ok ? (
                                    <CircleCheck className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                ) : (
                                    <CircleX className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                )}
                                <span>{connectMsg.text}</span>
                            </div>
                        )}

                        <motion.div
                            whileHover={{ scale: !canSubmit ? 1 : 1.01 }}
                            whileTap={{ scale: !canSubmit ? 1 : 0.98 }}
                        >
                            <Button
                                type="submit"
                                disabled={!canSubmit}
                                className="w-full bg-sky-600 hover:bg-sky-500 text-white font-semibold h-10 text-sm transition-colors shadow-[0_0_15px_rgba(14,165,233,0.15)] hover:shadow-[0_0_20px_rgba(14,165,233,0.3)]"
                            >
                                {isPending ? (
                                    <>
                                        <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Connecting...
                                    </>
                                ) : (
                                    <>
                                        <PlugZap className="w-4 h-4 mr-2" />{' '}
                                        {status?.connected ? 'Update PayPal Connection' : 'Connect PayPal'}
                                    </>
                                )}
                            </Button>
                        </motion.div>
                    </form>

                    <div className="grid grid-cols-2 gap-2 text-[10px] text-zinc-600">
                        {[
                            { icon: Shield, label: 'Verified via PayPal OAuth2' },
                            { icon: Zap, label: 'Orders & Subscriptions tracked' },
                        ].map(({ icon: Icon, label }) => (
                            <div
                                key={label}
                                className="flex flex-col items-center gap-1 bg-zinc-950/50 rounded-lg p-2 border border-zinc-800 text-center"
                            >
                                <Icon className="w-3.5 h-3.5 text-sky-400/60" />
                                <span>{label}</span>
                            </div>
                        ))}
                    </div>
                </CardContent>
            </Card>
        </motion.div>
    );
}
