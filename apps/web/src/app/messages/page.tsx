"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Crown,
  Inbox,
  LoaderCircle,
  MessageCircle,
  Package,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

type Conversation = {
  id: string;
  listing_id: string;
  listing_title: string;
  listing_price?: number | null;
  my_role: "buyer" | "seller";
  other_party_name?: string | null;
  last_message?: string | null;
  last_message_at?: string | null;
  last_message_is_mine?: boolean;
  unread_count?: number;
  created_at?: string | null;
  updated_at?: string | null;
};

type ConversationsResponse = {
  items: Conversation[];
  count: number;
};

type ChatMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at?: string | null;
  is_mine: boolean;
};

type MessagesResponse = {
  items: ChatMessage[];
  count: number;
};

type BuyerQuota = {
  mode: "free" | "subscription";
  plan_code: string;
  limit: number;
  used: number;
  remaining: number;
  window_hours?: number;
  window_started_at?: string;
  resets_at?: string;
  starts_at?: string;
  expires_at?: string;
  reset_timezone?: string;
};

type BuyerPlan = {
  code: "starter" | "plus" | "pro";
  name: string;
  price_paise: number;
  price_inr: number;
  daily_message_limit: number;
  duration_days: number;
};

type BuyerPlansResponse = {
  free: {
    message_limit: number;
    window_hours: number;
  };
  plans: BuyerPlan[];
};

type CheckoutResponse = {
  message: string;
  subscription_id: string;
  plan_code: string;
  plan_name: string;
  key_id: string;
  order_id: string;
  amount: number;
  currency: "INR";
  price_inr: number;
  daily_message_limit: number;
  duration_days: number;
};

type RazorpayPaymentResponse = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

type RazorpayOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  theme: { color: string };
  prefill?: { email?: string };
  modal?: { ondismiss?: () => void };
  handler: (payment: RazorpayPaymentResponse) => void;
};

type RazorpayInstance = {
  open: () => void;
  on: (event: string, callback: (response: { error?: { description?: string } }) => void) => void;
};

type RazorpayWindow = Window & {
  Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
};

function formatMessageTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatPrice(value?: number | null) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return null;
  }
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(value));
}

function loadRazorpayScript() {
  return new Promise<boolean>((resolve) => {
    const existingWindow = window as RazorpayWindow;
    if (existingWindow.Razorpay) {
      resolve(true);
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );

    if (existingScript) {
      existingScript.addEventListener("load", () => resolve(true), { once: true });
      existingScript.addEventListener("error", () => resolve(false), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(Boolean((window as RazorpayWindow).Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function MessagesPage() {
  const router = useRouter();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [buyerQuota, setBuyerQuota] = useState<BuyerQuota | null>(null);
  const [plans, setPlans] = useState<BuyerPlan[]>([]);
  const [quotaLoading, setQuotaLoading] = useState(true);
  const [showPlans, setShowPlans] = useState(false);
  const [checkingOutPlan, setCheckingOutPlan] = useState<string | null>(null);
  const hasInitializedConversationSelection = useRef(false);
  const requestedConversationHandled = useRef(false);

  const selectedConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedConversationId) ?? null,
    [conversations, selectedConversationId],
  );

  const unreadTotal = useMemo(
    () => conversations.reduce(
      (total, conversation) => total + Math.max(0, conversation.unread_count ?? 0),
      0,
    ),
    [conversations],
  );

  const filteredConversations = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return conversations;
    return conversations.filter((conversation) =>
      [
        conversation.listing_title,
        conversation.other_party_name,
        conversation.last_message,
        conversation.my_role,
      ].some((value) => String(value ?? "").toLowerCase().includes(query)),
    );
  }, [conversations, search]);

  const getAccessToken = useCallback(async () => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw new Error(sessionError.message);
    const token = data.session?.access_token;
    if (!token) {
      router.replace("/auth");
      return null;
    }
    setUserEmail(data.session?.user.email ?? null);
    return token;
  }, [router]);

  const loadBuyerQuota = useCallback(async (showSpinner = false) => {
    if (showSpinner) setQuotaLoading(true);
    try {
      const token = await getAccessToken();
      if (!token) return;
      const response = await fetch(`${API_BASE_URL}/api/buyer-subscriptions/status`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || `Unable to load message allowance (${response.status}).`);
      }
      setBuyerQuota(body as BuyerQuota);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load your message allowance.");
    } finally {
      setQuotaLoading(false);
    }
  }, [getAccessToken]);

  const loadPlans = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/buyer-subscriptions/plans`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || "Unable to load buyer plans.");
      }
      const result = body as BuyerPlansResponse;
      setPlans(Array.isArray(result.plans) ? result.plans : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load buyer plans.");
    }
  }, []);

  const loadConversations = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    setError("");

    try {
      const token = await getAccessToken();
      if (!token) return;

      const response = await fetch(`${API_BASE_URL}/api/conversations`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
      });

      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || `Unable to load messages (${response.status}).`);
      }

      const result = body as ConversationsResponse;
      const items = Array.isArray(result.items) ? result.items : [];
      setConversations(items);

      const requestedConversationId =
        !requestedConversationHandled.current && typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("conversation")
          : null;
      if (requestedConversationId && items.some((item) => item.id === requestedConversationId)) {
        requestedConversationHandled.current = true;
      }

      setSelectedConversationId((current) => {
        if (requestedConversationId && items.some((item) => item.id === requestedConversationId)) {
          hasInitializedConversationSelection.current = true;
          return requestedConversationId;
        }
        if (current && items.some((item) => item.id === current)) {
          hasInitializedConversationSelection.current = true;
          return current;
        }
        if (!hasInitializedConversationSelection.current) {
          hasInitializedConversationSelection.current = true;
          return items[0]?.id ?? null;
        }
        return null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load your conversations.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [getAccessToken]);

  const loadMessages = useCallback(async (conversationId: string, showSpinner = true) => {
    if (showSpinner) {
      setMessagesLoading(true);
      setMessages([]);
    }
    setError("");

    try {
      const token = await getAccessToken();
      if (!token) return;

      const response = await fetch(
        `${API_BASE_URL}/api/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
          cache: "no-store",
        },
      );

      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || `Unable to load this conversation (${response.status}).`);
      }

      const result = body as MessagesResponse;
      setMessages(Array.isArray(result.items) ? result.items : []);
      // The authenticated API marks this participant's conversation as read.
      setConversations((current) => current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, unread_count: 0 }
          : conversation,
      ));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load this conversation.");
    } finally {
      if (showSpinner) setMessagesLoading(false);
    }
  }, [getAccessToken]);

  useEffect(() => {
    void loadConversations();
    void loadBuyerQuota();
    void loadPlans();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session) {
        router.replace("/auth");
        return;
      }
      setUserEmail(session.user.email ?? null);
      void loadConversations();
      void loadBuyerQuota(true);
    });

    const interval = window.setInterval(() => {
      void loadConversations();
    }, 10000);

    return () => {
      subscription.unsubscribe();
      window.clearInterval(interval);
    };
  }, [loadBuyerQuota, loadConversations, loadPlans, router]);

  useEffect(() => {
    if (!selectedConversationId) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedConversationId);

    const interval = window.setInterval(() => {
      void loadMessages(selectedConversationId, false);
    }, 5000);

    return () => window.clearInterval(interval);
  }, [selectedConversationId, loadMessages]);

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || !selectedConversationId || sending) return;

    if (selectedConversation?.my_role === "buyer" && buyerQuota && buyerQuota.remaining <= 0) {
      setShowPlans(true);
      setError("Your message allowance is used up. Choose a plan to continue messaging.");
      return;
    }

    setSending(true);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) return;

      const response = await fetch(
        `${API_BASE_URL}/api/conversations/${encodeURIComponent(selectedConversationId)}/messages`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ body }),
        },
      );

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 402) {
          setShowPlans(true);
          await loadBuyerQuota(true);
          throw new Error(result.detail || "Your message allowance is used up. Choose a plan to continue.");
        }
        throw new Error(result.detail || `Unable to send message (${response.status}).`);
      }

      setDraft("");
      if (result.quota && result.quota.role === "buyer") {
        setBuyerQuota((current) => ({
          mode: result.quota.window === "daily" ? "subscription" : "free",
          plan_code: result.quota.plan_code,
          limit: result.quota.limit,
          used: result.quota.used,
          remaining: result.quota.remaining,
          window_hours: result.quota.window === "12_hours" ? 12 : current?.window_hours,
          window_started_at: result.quota.window_started_at ?? current?.window_started_at,
          starts_at: current?.starts_at,
          expires_at: current?.expires_at,
        }));
        if (result.quota.remaining <= 0) {
          setShowPlans(true);
          setNotice("You've used your current message allowance. Pick a plan to keep chatting.");
        }
      }
      await loadMessages(selectedConversationId, false);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send your message.");
    } finally {
      setSending(false);
    }
  }

  async function subscribeToPlan(plan: BuyerPlan) {
    if (checkingOutPlan) return;
    setCheckingOutPlan(plan.code);
    setError("");
    setNotice("");

    try {
      const token = await getAccessToken();
      if (!token) return;

      const checkoutResponse = await fetch(`${API_BASE_URL}/api/buyer-subscriptions/checkout`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ plan_code: plan.code }),
      });
      const checkoutBody = await checkoutResponse.json().catch(() => ({}));
      if (!checkoutResponse.ok) {
        throw new Error(checkoutBody.detail || "Unable to create subscription checkout.");
      }

      const checkout = checkoutBody as CheckoutResponse;
      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded || !(window as RazorpayWindow).Razorpay) {
        throw new Error("Razorpay checkout could not load. Check your connection and try again.");
      }

      const Razorpay = (window as RazorpayWindow).Razorpay!;
      const checkoutOptions: RazorpayOptions = {
        key: checkout.key_id,
        amount: checkout.amount,
        currency: checkout.currency,
        name: "MINX",
        description: `${checkout.plan_name} buyer subscription`,
        order_id: checkout.order_id,
        theme: { color: "#C7FF4D" },
        prefill: userEmail ? { email: userEmail } : undefined,
        modal: {
          ondismiss: () => setCheckingOutPlan(null),
        },
        handler: (payment) => {
          void (async () => {
            try {
              const verifyResponse = await fetch(`${API_BASE_URL}/api/buyer-subscriptions/verify`, {
                method: "POST",
                headers: {
                  Accept: "application/json",
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify(payment),
              });
              const verifyBody = await verifyResponse.json().catch(() => ({}));
              if (!verifyResponse.ok) {
                throw new Error(
                  verifyBody.detail
                    || "Payment was completed, but MINX could not verify your subscription. Refresh your plan status before trying again.",
                );
              }

              setNotice(`${checkout.plan_name} is active. You can continue messaging now.`);
              setShowPlans(false);
              await loadBuyerQuota(true);
            } catch (err) {
              setError(err instanceof Error ? err.message : "Unable to verify your subscription.");
            } finally {
              setCheckingOutPlan(null);
            }
          })();
        },
      };

      const razorpay = new Razorpay(checkoutOptions);
      razorpay.on("payment.failed", (response) => {
        setError(response.error?.description || "Payment failed. You can try again.");
        setCheckingOutPlan(null);
      });
      razorpay.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start payment.");
      setCheckingOutPlan(null);
    }
  }

  const isBuyer = selectedConversation?.my_role === "buyer";
  const otherPartyLabel = isBuyer ? "Seller" : "Buyer";
  const buyerLimitReached = Boolean(isBuyer && buyerQuota && buyerQuota.remaining <= 0);
  const quotaPercent = buyerQuota?.limit
    ? Math.min(100, Math.max(0, (buyerQuota.used / buyerQuota.limit) * 100))
    : 0;

  return (
    <main className="min-h-screen bg-[#080a08] text-white">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-48 left-[18%] h-[440px] w-[440px] rounded-full bg-lime-300/[0.07] blur-[145px]" />
        <div className="absolute right-[-100px] top-[38%] h-[360px] w-[360px] rounded-full bg-emerald-400/[0.045] blur-[130px]" />
      </div>

      <div className="relative mx-auto max-w-[1500px] px-4 py-5 sm:px-6 lg:px-8">
        <header className="mb-7 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.09] pb-5">
          <a href="/" className="inline-flex items-center gap-3" aria-label="MINX home">
            <span className="flex h-10 w-10 rotate-[-5deg] items-center justify-center rounded-xl bg-lime-300 text-xl font-black text-black">M</span>
            <span className="text-2xl font-black tracking-[-0.06em]">MINX<span className="text-lime-300">.</span></span>
          </a>
          <div className="flex items-center gap-2">
            <span className="hidden max-w-[220px] truncate text-xs text-white/40 sm:inline">{userEmail ?? "Signed in"}</span>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2.5 text-sm text-white/65 transition hover:border-lime-300/30 hover:text-lime-200"
            >
              <ArrowLeft size={16} /> Marketplace
            </button>
          </div>
        </header>

        <section className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-2 inline-flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.2em] text-lime-200">
              <MessageCircle size={15} /> MINX MESSAGES
              {unreadTotal > 0 && (
                <span className="rounded-full border border-lime-300/25 bg-lime-300/15 px-2.5 py-1 text-[10px] tracking-normal text-lime-100">
                  {unreadTotal} new
                </span>
              )}
            </p>
            <h1 className="text-3xl font-black tracking-tight sm:text-4xl">Your conversations<span className="text-lime-300">.</span></h1>
            <p className="mt-2 text-sm text-white/45">Talk directly with buyers and sellers about marketplace items.</p>
          </div>
          <button
            type="button"
            onClick={() => {
              void loadConversations(true);
              void loadBuyerQuota(true);
            }}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm text-white/65 transition hover:border-lime-300/30 hover:text-lime-200 disabled:opacity-40"
          >
            <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} /> Refresh inbox
          </button>
        </section>

        {error && (
          <div role="alert" className="mb-4 rounded-2xl border border-red-300/20 bg-red-300/[0.07] px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {notice && (
          <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-2xl border border-lime-300/20 bg-lime-300/[0.07] px-4 py-3 text-sm text-lime-100">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice" className="shrink-0 text-lime-100/60 hover:text-lime-100">
              <X size={16} />
            </button>
          </div>
        )}

        <section className="grid min-h-[620px] overflow-hidden rounded-[28px] border border-lime-300/15 bg-[#0d110d]/95 shadow-[0_30px_100px_rgba(0,0,0,0.25)] lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          <aside className={`border-b border-white/[0.08] lg:border-b-0 lg:border-r ${selectedConversationId ? "hidden lg:block" : "block"}`}>
            <div className="border-b border-white/[0.08] p-4 sm:p-5">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-bold text-white">Inbox <span className="ml-1 text-xs font-medium text-white/35">{conversations.length}</span></p>
                <Inbox size={17} className="text-lime-200/65" />
              </div>
              <label className="relative block">
                <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/30" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search people or items…"
                  className="w-full rounded-xl border border-white/10 bg-white/[0.035] py-3 pl-10 pr-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-lime-300/35"
                />
              </label>
            </div>

            <div className="max-h-[68vh] space-y-2 overflow-y-auto p-3 sm:p-4">
              {loading ? (
                <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-white/40">
                  <LoaderCircle size={18} className="animate-spin" /> Loading conversations…
                </div>
              ) : filteredConversations.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/10 px-5 py-10 text-center">
                  <MessageCircle size={28} className="mx-auto text-white/25" />
                  <p className="mt-3 text-sm font-semibold text-white/70">
                    {search ? "No matching conversations" : "No conversations yet"}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-white/40">
                    {search ? "Try a different search term." : "When you contact a seller or receive a buyer enquiry, it will appear here."}
                  </p>
                </div>
              ) : (
                filteredConversations.map((conversation) => {
                  const selected = selectedConversationId === conversation.id;
                  const unread = Math.max(0, conversation.unread_count ?? 0);
                  const previewSender = conversation.last_message_is_mine
                    ? "You"
                    : conversation.other_party_name || "MINX member";
                  return (
                    <button
                      key={conversation.id}
                      type="button"
                      onClick={() => setSelectedConversationId(conversation.id)}
                      className={`w-full rounded-2xl border p-4 text-left transition ${selected ? "border-lime-300/35 bg-lime-300/[0.09]" : "border-white/[0.07] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]"}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-white">{conversation.other_party_name || `MINX ${conversation.my_role === "buyer" ? "seller" : "buyer"}`}</p>
                          <p className="mt-1 truncate text-xs font-semibold text-lime-200/85">{conversation.listing_title || "Marketplace item"}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {unread > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-lime-300 px-1.5 text-[10px] font-black text-black">{unread}</span>}
                          <span className="rounded-full border border-white/10 px-2 py-1 text-[9px] text-white/40">{conversation.my_role === "buyer" ? "Seller" : "Buyer"}</span>
                        </div>
                      </div>
                      <p className={`mt-3 truncate text-xs ${unread > 0 ? "font-semibold text-white/80" : "text-white/45"}`}>
                        {conversation.last_message ? `${previewSender}: ${conversation.last_message}` : "No messages yet"}
                      </p>
                      <p className="mt-2 text-[10px] text-white/30">{formatMessageTime(conversation.last_message_at || conversation.updated_at)}</p>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          <div className={`min-w-0 ${selectedConversationId ? "flex" : "hidden lg:flex"} flex-col bg-black/10`}>
            {selectedConversation ? (
              <>
                <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-4 sm:px-6">
                  <button
                    type="button"
                    onClick={() => setSelectedConversationId(null)}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 text-white/60 hover:border-lime-300/30 hover:text-lime-200 lg:hidden"
                    aria-label="Back to conversations"
                  >
                    <ArrowLeft size={17} />
                  </button>
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-lime-300/20 bg-lime-300/[0.08] text-lime-200">
                    <Package size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-white">{selectedConversation.other_party_name || `MINX ${otherPartyLabel.toLowerCase()}`}</p>
                    <p className="mt-1 truncate text-xs text-white/40">{selectedConversation.listing_title}{formatPrice(selectedConversation.listing_price) ? ` · ${formatPrice(selectedConversation.listing_price)}` : ""}</p>
                  </div>
                  <span className="hidden rounded-full border border-white/10 px-3 py-1.5 text-[10px] text-white/45 sm:inline-flex">{otherPartyLabel}</span>
                </div>

                {isBuyer && (
                  <div className="border-b border-white/[0.07] px-4 py-3 sm:px-6">
                    {quotaLoading ? (
                      <div className="flex items-center gap-2 text-xs text-white/40">
                        <LoaderCircle size={14} className="animate-spin" /> Checking your message allowance…
                      </div>
                    ) : buyerQuota ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-white/80">
                              {buyerQuota.mode === "subscription"
                                ? `${buyerQuota.plan_code.toUpperCase()} plan`
                                : "Free messages"}
                            </span>
                            <span className="text-white/35">
                              {buyerQuota.remaining} of {buyerQuota.limit} remaining
                              {buyerQuota.mode === "free" ? " · per 12-hour window" : " · today"}
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-lime-300 transition-all"
                              style={{ width: `${quotaPercent}%` }}
                            />
                          </div>
                          {buyerQuota.mode === "subscription" && buyerQuota.expires_at && (
                            <p className="mt-1.5 text-[10px] text-white/35">
                              Plan expires {formatDate(buyerQuota.expires_at)} · Daily reset uses India time.
                            </p>
                          )}
                          {buyerQuota.mode === "free" && buyerQuota.resets_at && (
                            <p className="mt-1.5 text-[10px] text-white/35">
                              Free allowance renews {formatDate(buyerQuota.resets_at)}.
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowPlans((value) => !value)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-lime-300/25 px-3 py-2 text-xs font-bold text-lime-100 transition hover:bg-lime-300/10"
                        >
                          <Crown size={14} /> {buyerQuota.mode === "subscription" ? "Change plan" : "View plans"}
                        </button>
                      </div>
                    ) : (
                      <p className="text-xs text-white/40">Your message allowance could not be loaded. Refresh to try again.</p>
                    )}
                  </div>
                )}

                {isBuyer && showPlans && (
                  <div className="border-b border-lime-300/15 bg-lime-300/[0.025] px-4 py-4 sm:px-6">
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div>
                        <p className="inline-flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.16em] text-lime-200">
                          <Sparkles size={13} /> MINX MESSAGE PLANS
                        </p>
                        <h3 className="mt-1 text-base font-black text-white">Keep the conversation going.</h3>
                        <p className="mt-1 text-xs text-white/45">One-time payment. No automatic renewal.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowPlans(false)}
                        aria-label="Close plans"
                        className="rounded-lg border border-white/10 p-1.5 text-white/45 hover:text-white"
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="grid gap-2 md:grid-cols-3">
                      {plans.map((plan) => (
                        <div
                          key={plan.code}
                          className={`rounded-2xl border p-3 ${plan.code === "plus" ? "border-lime-300/35 bg-lime-300/[0.07]" : "border-white/10 bg-white/[0.025]"}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-black text-white">{plan.name}</p>
                            {plan.code === "plus" && (
                              <span className="rounded-full bg-lime-300 px-2 py-0.5 text-[9px] font-black uppercase text-black">Popular</span>
                            )}
                          </div>
                          <p className="mt-2 text-2xl font-black tracking-tight text-white">
                            ₹{plan.price_inr}
                            <span className="ml-1 text-[10px] font-semibold text-white/35">/{plan.duration_days} days</span>
                          </p>
                          <p className="mt-1 text-xs text-lime-100/80">{plan.daily_message_limit} buyer messages per day</p>
                          <button
                            type="button"
                            onClick={() => void subscribeToPlan(plan)}
                            disabled={Boolean(checkingOutPlan)}
                            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-lime-300 px-3 py-2.5 text-xs font-black text-black transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {checkingOutPlan === plan.code ? (
                              <><LoaderCircle size={14} className="animate-spin" /> Opening checkout…</>
                            ) : (
                              <>Choose {plan.name} <ArrowLeft size={13} className="rotate-180" /></>
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                    {plans.length === 0 && (
                      <p className="mt-2 text-xs text-white/40">Plans are temporarily unavailable. Please refresh and try again.</p>
                    )}
                  </div>
                )}

                <div className="flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-6" aria-live="polite">
                  {messagesLoading ? (
                    <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-white/40">
                      <LoaderCircle size={18} className="animate-spin" /> Loading messages…
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="flex min-h-48 flex-col items-center justify-center text-center">
                      <MessageCircle size={30} className="text-lime-200/40" />
                      <p className="mt-3 text-sm font-semibold text-white/70">Start the conversation</p>
                      <p className="mt-1 text-xs text-white/40">Send a message about this listing.</p>
                    </div>
                  ) : (
                    messages.map((message) => (
                      <div key={message.id} className={`flex ${message.is_mine ? "justify-end" : "justify-start"}`}>
                        <div className={`max-w-[85%] rounded-2xl px-4 py-3 sm:max-w-[75%] ${message.is_mine ? "bg-lime-300 text-black" : "border border-white/10 bg-white/[0.055] text-white"}`}>
                          <p className="whitespace-pre-wrap break-words text-sm leading-6">{message.body}</p>
                          <p className={`mt-1 text-[10px] ${message.is_mine ? "text-black/50" : "text-white/35"}`}>{formatMessageTime(message.created_at)}</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {isBuyer && buyerLimitReached && (
                  <div className="border-t border-amber-300/15 bg-amber-300/[0.045] px-4 py-3 sm:px-6">
                    <p className="text-xs font-semibold text-amber-100">
                      Message limit reached. Choose a plan above to send more messages.
                    </p>
                  </div>
                )}

                <form onSubmit={sendMessage} className="flex items-center gap-2 border-t border-white/[0.08] p-3 sm:p-4">
                  <input
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={
                      isBuyer && buyerLimitReached
                        ? "Choose a plan to continue messaging…"
                        : `Message ${otherPartyLabel.toLowerCase()}…`
                    }
                    maxLength={2000}
                    aria-label="Write a message"
                    disabled={Boolean(isBuyer && (buyerLimitReached || quotaLoading))}
                    className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-sm text-white outline-none placeholder:text-white/30 focus:border-lime-300/40 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={!draft.trim() || sending || Boolean(isBuyer && (buyerLimitReached || quotaLoading))}
                    aria-label="Send message"
                    className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-lime-300 text-black transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {sending ? <LoaderCircle size={18} className="animate-spin" /> : <Send size={18} />}
                  </button>
                </form>
                {!isBuyer && (
                  <p className="border-t border-white/[0.06] px-4 py-2 text-center text-[10px] text-white/30 sm:px-6">
                    Seller replies are always free and unlimited.
                  </p>
                )}
              </>
            ) : (
              <div className="flex min-h-[520px] flex-1 flex-col items-center justify-center p-8 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-lime-300/20 bg-lime-300/[0.07] text-lime-200/70">
                  <MessageCircle size={29} />
                </div>
                <h2 className="mt-5 text-lg font-bold text-white/85">Select a conversation</h2>
                <p className="mt-2 max-w-sm text-sm leading-6 text-white/40">Choose a buyer or seller on the left to read your messages and reply.</p>
                {conversations.length > 0 && (
                  <button type="button" onClick={() => setSelectedConversationId(conversations[0].id)} className="mt-5 rounded-xl bg-lime-300 px-4 py-2.5 text-sm font-bold text-black hover:bg-lime-200">Open latest conversation</button>
                )}
              </div>
            )}
          </div>
        </section>

        <p className="mt-4 flex items-center justify-center gap-2 text-center text-[10px] text-white/30">
          <CheckCheck size={13} className="text-lime-200/50" /> Conversations refresh automatically while this page is open.
        </p>
      </div>
    </main>
  );
}
