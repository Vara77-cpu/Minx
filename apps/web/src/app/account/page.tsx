"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Bookmark,
  CheckCircle2,
  Clock3,
  Heart,
  LoaderCircle,
  MessageCircle,
  Package,
  Settings,
  ShoppingBag,
  Store,
  Trash2,
  UserRound,
} from "lucide-react";
import type { MinxListing } from "@/lib/api";
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

type Profile = {
  id?: string;
  full_name?: string | null;
  phone?: string | null;
  email?: string | null;
};

type Conversation = {
  id: string;
  listing_id: string;
  listing_title?: string | null;
  listing_price?: number | null;
  my_role?: "buyer" | "seller";
  other_party_name?: string | null;
  last_message?: string | null;
  last_message_at?: string | null;
};

const favoriteStorageKey = (userId: string) => `minx:favorites:${userId}`;

function readFavoriteIds(userId: string): number[] {
  try {
    const raw = window.localStorage.getItem(favoriteStorageKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((value): value is number => Number.isInteger(value) && value > 0)
      : [];
  } catch {
    return [];
  }
}

function formatPrice(price?: number | null) {
  if (price == null || !Number.isFinite(Number(price))) return "Price unavailable";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(price));
}

function formatDate(value?: string | null) {
  if (!value) return "Recent conversation";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Recent conversation";
  return parsed.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function AccountDashboardPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile>({});
  const [email, setEmail] = useState("");
  const [userId, setUserId] = useState("");
  const [favoriteIds, setFavoriteIds] = useState<number[]>([]);
  const [savedListings, setSavedListings] = useState<MinxListing[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [profileError, setProfileError] = useState("");
  const [conversationError, setConversationError] = useState("");
  const [savedItemsError, setSavedItemsError] = useState("");

  const displayName = useMemo(() => {
    const name = profile.full_name?.trim();
    if (name) return name;
    return email ? email.split("@")[0] : "MINX member";
  }, [profile.full_name, email]);

  const initials = useMemo(() => {
    const parts = displayName.split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "M";
  }, [displayName]);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setProfileError("");
    setConversationError("");
    setSavedItemsError("");

    try {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError) throw new Error(sessionError.message);
      if (!session?.access_token || !session.user.id) {
        router.replace("/auth");
        return;
      }

      const activeUserId = session.user.id;
      setUserId(activeUserId);
      setEmail(session.user.email ?? "");

      const savedItemsPromise = (async () => {
        const legacyKey = favoriteStorageKey(activeUserId);
        const legacyIds = readFavoriteIds(activeUserId);

        const fetchSavedItems = async (): Promise<MinxListing[]> => {
          const response = await fetch(`${API_BASE_URL}/api/my/saved-items`, {
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            cache: "no-store",
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) {
            throw new Error(body.detail || `Unable to load saved items (${response.status}).`);
          }
          return Array.isArray(body.items) ? (body.items as MinxListing[]) : [];
        };

        let items = await fetchSavedItems();
        const remoteIds = new Set(items.map((item) => Number(item.id)));
        const missingLegacyIds = legacyIds.filter((id) => !remoteIds.has(id));

        if (missingLegacyIds.length > 0) {
          await Promise.allSettled(
            missingLegacyIds.map((listingId) =>
              fetch(`${API_BASE_URL}/api/my/saved-items`, {
                method: "POST",
                headers: {
                  Accept: "application/json",
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ listing_id: listingId }),
              }),
            ),
          );
          items = await fetchSavedItems();
        }

        try {
          window.localStorage.removeItem(legacyKey);
        } catch {
          // The cloud copy is authoritative after successful retrieval.
        }

        return items;
      })();

      const profilePromise = fetch(`${API_BASE_URL}/api/my/profile`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        cache: "no-store",
      }).then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(body.detail || `Unable to load profile (${response.status}).`);
        }
        return body.profile as Profile;
      });

      const conversationsPromise = fetch(`${API_BASE_URL}/api/conversations`, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        cache: "no-store",
      }).then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(body.detail || `Unable to load messages (${response.status}).`);
        }
        return Array.isArray(body.items) ? (body.items as Conversation[]) : [];
      });

      const [profileResult, conversationsResult, savedItemsResult] = await Promise.allSettled([
        profilePromise,
        conversationsPromise,
        savedItemsPromise,
      ]);

      if (profileResult.status === "fulfilled") {
        setProfile(profileResult.value ?? {});
      } else {
        setProfileError(
          profileResult.reason instanceof Error
            ? profileResult.reason.message
            : "Unable to load account details.",
        );
        const metadata = session.user.user_metadata ?? {};
        setProfile({
          full_name: String(metadata.full_name ?? metadata.name ?? ""),
          phone: String(metadata.phone ?? ""),
          email: session.user.email ?? "",
        });
      }

      if (conversationsResult.status === "fulfilled") {
        setConversations(conversationsResult.value);
      } else {
        setConversationError(
          conversationsResult.reason instanceof Error
            ? conversationsResult.reason.message
            : "Unable to load conversations.",
        );
        setConversations([]);
      }

      if (savedItemsResult.status === "fulfilled") {
        const items = savedItemsResult.value;
        setSavedListings(items);
        setFavoriteIds(items.map((listing) => Number(listing.id)).filter((id) => Number.isInteger(id) && id > 0));
      } else {
        setSavedItemsError(
          savedItemsResult.reason instanceof Error
            ? savedItemsResult.reason.message
            : "Unable to load cloud saved items.",
        );
        setSavedListings([]);
        setFavoriteIds([]);
      }
    } catch (error) {
      if (error instanceof Error && error.message) {
        setProfileError(error.message);
      }
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  async function removeFavorite(id: number) {
    if (!userId) return;

    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      const token = data.session?.access_token;
      if (!token || data.session?.user.id !== userId) {
        router.replace("/auth");
        return;
      }

      const response = await fetch(`${API_BASE_URL}/api/my/saved-items/${id}`, {
        method: "DELETE",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || `Unable to remove saved item (${response.status}).`);
      }

      setFavoriteIds((current) => current.filter((savedId) => savedId !== id));
      setSavedListings((current) => current.filter((listing) => Number(listing.id) !== id));
      setSavedItemsError("");
    } catch (error) {
      setSavedItemsError(
        error instanceof Error ? error.message : "Unable to update your cloud saved items.",
      );
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#080a08] text-white">
        <div className="flex items-center gap-3 text-sm text-white/55">
          <LoaderCircle className="h-5 w-5 animate-spin text-lime-300" />
          Loading your MINX account…
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#080a08] text-white">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -right-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-lime-300/[0.07] blur-[130px]" />
        <div className="absolute -bottom-48 -left-40 h-[28rem] w-[28rem] rounded-full bg-emerald-400/[0.05] blur-[130px]" />
      </div>

      <div className="relative mx-auto max-w-7xl px-4 py-7 sm:px-6 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.09] pb-6">
          <Link href="/" className="flex items-center gap-3" aria-label="MINX marketplace home">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-lime-300 font-black text-black">M</span>
            <span className="text-xl font-black tracking-[0.15em]">MIN<span className="text-lime-300">X</span></span>
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/messages" className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-sm text-white/75 transition hover:border-lime-300/30 hover:text-lime-200">
              <MessageCircle size={16} /> Messages
            </Link>
            <Link href="/seller/settings" className="inline-flex items-center gap-2 rounded-xl bg-lime-300 px-4 py-2.5 text-sm font-semibold text-black transition hover:bg-lime-200">
              <Settings size={16} /> Profile settings
            </Link>
          </div>
        </header>

        <section className="py-9 sm:py-12">
          <p className="text-xs font-bold uppercase tracking-[0.24em] text-lime-300">MINX MEMBER AREA</p>
          <div className="mt-4 flex flex-wrap items-center gap-5">
            <div className="grid h-16 w-16 place-items-center rounded-3xl border border-lime-300/25 bg-lime-300/10 text-xl font-black text-lime-200">{initials}</div>
            <div className="min-w-0 flex-1">
              <h1 className="text-3xl font-black tracking-tight sm:text-5xl">Welcome, <span className="text-lime-300">{displayName}</span>.</h1>
              <p className="mt-2 break-all text-sm text-white/45">{email}</p>
            </div>
            <Link href="/" className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm text-white/75 transition hover:border-lime-300/30 hover:text-lime-200">
              <ShoppingBag size={16} /> Explore marketplace
            </Link>
          </div>
        </section>

        {profileError && (
          <div role="alert" className="mb-5 rounded-2xl border border-amber-300/20 bg-amber-300/[0.06] p-4 text-sm text-amber-100">{profileError}</div>
        )}

        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-white/[0.09] bg-white/[0.025] p-5">
            <div className="flex items-center justify-between text-white/50"><span className="text-sm">Saved items</span><Heart size={18} className="text-lime-300" /></div>
            <p className="mt-4 text-3xl font-black tabular-nums">{favoriteIds.length}</p>
            <p className="mt-1 text-xs text-white/35">Saved on this browser</p>
          </div>
          <div className="rounded-2xl border border-white/[0.09] bg-white/[0.025] p-5">
            <div className="flex items-center justify-between text-white/50"><span className="text-sm">Conversations</span><MessageCircle size={18} className="text-lime-300" /></div>
            <p className="mt-4 text-3xl font-black tabular-nums">{conversations.length}</p>
            <p className="mt-1 text-xs text-white/35">Buyer and seller messages</p>
          </div>
          <div className="rounded-2xl border border-white/[0.09] bg-white/[0.025] p-5">
            <div className="flex items-center justify-between text-white/50"><span className="text-sm">Purchases</span><Package size={18} className="text-white/35" /></div>
            <p className="mt-4 text-2xl font-black text-white/55">Coming later</p>
            <p className="mt-1 text-xs text-white/35">Buyer checkout is not enabled yet</p>
          </div>
          <div className="rounded-2xl border border-white/[0.09] bg-white/[0.025] p-5">
            <div className="flex items-center justify-between text-white/50"><span className="text-sm">Account status</span><CheckCircle2 size={18} className="text-lime-300" /></div>
            <p className="mt-4 text-2xl font-black">Signed in</p>
            <p className="mt-1 text-xs text-white/35">Your MINX account is active</p>
          </div>
        </section>

        <section className="mt-9 grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,0.9fr)]">
          <div className="rounded-3xl border border-white/[0.09] bg-[#101510]/85 p-5 sm:p-7">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-lime-200"><Bookmark size={15} /> Your saved finds</p>
                <h2 className="mt-2 text-2xl font-bold">Saved items</h2>
                <p className="mt-1 text-sm text-white/45">Keep track of listings you want to revisit.</p>
              </div>
              <Link href="/#listings" className="inline-flex items-center gap-2 text-sm text-lime-200 hover:text-lime-100">Explore more <ArrowRight size={15} /></Link>
            </div>
            {savedItemsError && <p role="alert" className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-sm text-amber-100">{savedItemsError}</p>}
            {favoriteIds.length === 0 ? (
              <div className="mt-5 rounded-2xl border border-dashed border-white/10 p-7 text-center">
                <Heart size={27} className="mx-auto text-white/25" />
                <p className="mt-3 font-semibold text-white/75">No saved items yet</p>
                <p className="mt-1 text-sm text-white/40">Tap the heart on any marketplace listing to save it here.</p>
              </div>
            ) : savedListings.length === 0 ? (
              <div className="mt-5 rounded-2xl border border-white/10 p-6 text-sm text-white/45">Your saved item IDs are stored on this browser, but those listings are no longer available or could not be loaded.</div>
            ) : (
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {savedListings.map((listing) => (
                  <article key={listing.id} className="overflow-hidden rounded-2xl border border-white/10 bg-black/20">
                    <div className="h-40 overflow-hidden bg-white/[0.04]">
                      <img src={listing.image} alt={listing.title} className="h-full w-full object-cover" loading="lazy" />
                    </div>
                    <div className="p-4">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-lime-200/75">{listing.category}</p>
                      <h3 className="mt-1 truncate font-semibold">{listing.title}</h3>
                      <div className="mt-3 flex items-center justify-between gap-2">
                        <strong className="text-lg">{formatPrice(Number(listing.price))}</strong>
                        <button type="button" onClick={() => removeFavorite(Number(listing.id))} aria-label={`Remove ${listing.title} from saved items`} className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 text-white/55 transition hover:border-red-300/30 hover:text-red-200"><Trash2 size={15} /></button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <p className="mt-4 text-xs text-white/30">Saved items sync to your signed-in MINX account and follow you across browsers and devices.</p>
          </div>

          <div className="rounded-3xl border border-white/[0.09] bg-[#101510]/85 p-5 sm:p-7">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-lime-200"><MessageCircle size={15} /> MINX messages</p>
                <h2 className="mt-2 text-2xl font-bold">Recent conversations</h2>
              </div>
              <Link href="/messages" className="text-sm text-lime-200 hover:text-lime-100">View all</Link>
            </div>
            {conversationError && <p role="alert" className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-sm text-amber-100">{conversationError}</p>}
            {conversations.length === 0 ? (
              <div className="mt-5 rounded-2xl border border-dashed border-white/10 p-7 text-center">
                <MessageCircle size={27} className="mx-auto text-white/25" />
                <p className="mt-3 font-semibold text-white/75">No conversations yet</p>
                <p className="mt-1 text-sm text-white/40">Contact a seller from a listing to start a conversation.</p>
              </div>
            ) : (
              <div className="mt-5 space-y-2">
                {conversations.slice(0, 5).map((conversation) => (
                  <Link key={conversation.id} href="/messages" className="block rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4 transition hover:border-lime-300/25 hover:bg-lime-300/[0.04]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{conversation.other_party_name || "MINX member"}</p>
                        <p className="mt-1 truncate text-xs text-lime-200/80">{conversation.listing_title || "Marketplace listing"}</p>
                      </div>
                      <span className="shrink-0 text-[10px] text-white/35">{formatDate(conversation.last_message_at)}</span>
                    </div>
                    <p className="mt-2 truncate text-sm text-white/45">{conversation.last_message || "Conversation started"}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="mt-7 grid gap-4 md:grid-cols-2">
          <Link href="/seller" className="group rounded-3xl border border-white/[0.09] bg-white/[0.025] p-5 transition hover:border-lime-300/25 hover:bg-lime-300/[0.035] sm:p-6">
            <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-lime-300/10 text-lime-200"><Store size={19} /></span><div><h2 className="font-bold">Seller centre</h2><p className="text-xs text-white/40">Manage listings and seller messages</p></div></div>
            <p className="mt-4 flex items-center gap-2 text-sm text-lime-200">Open seller dashboard <ArrowRight size={15} className="transition group-hover:translate-x-1" /></p>
          </Link>
          <Link href="/seller/settings" className="group rounded-3xl border border-white/[0.09] bg-white/[0.025] p-5 transition hover:border-lime-300/25 hover:bg-lime-300/[0.035] sm:p-6">
            <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-lime-300/10 text-lime-200"><UserRound size={19} /></span><div><h2 className="font-bold">Profile & security</h2><p className="text-xs text-white/40">Update your display name and contact details</p></div></div>
            <p className="mt-4 flex items-center gap-2 text-sm text-lime-200">Manage account settings <ArrowRight size={15} className="transition group-hover:translate-x-1" /></p>
          </Link>
        </section>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-5 text-xs text-white/30">
          <span>MINX Account Centre · Good stuff. Better prices.</span>
          <button type="button" onClick={() => void loadAccount()} className="inline-flex items-center gap-2 text-white/50 transition hover:text-lime-200"><Clock3 size={14} /> Refresh account</button>
        </footer>
      </div>
    </main>
  );
}
