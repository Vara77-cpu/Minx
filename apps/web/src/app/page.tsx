"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { supabase } from "@/lib/supabase";

import {

  ArrowDownRight,

  ArrowRight,

  ArrowUpRight,

  Check,

  MessageCircle,
  LogOut,
  UserRound,

  Send,

  ChevronDown,

  Heart,

  MapPin,

  Menu,

  Search,


  SlidersHorizontal,

  Sparkles,

  Tag,

  X,

  Zap,

} from "lucide-react";

import type { MinxListing } from "@/lib/api";

const categories = [

  { name: "Mobiles", icon: "📱", count: "Phones & accessories", id: "mobiles" },

  { name: "Electronics", icon: "🎧", count: "Audio, TVs & gadgets", id: "electronics" },

  { name: "Vehicles", icon: "🏍️", count: "Cars, bikes & more", id: "vehicles" },

  { name: "Fashion", icon: "👟", count: "Clothing & footwear", id: "fashion" },

  {

    name: "Home & Living",

    icon: "🛋️",

    count: "Furniture & decor",

    id: "home-living",

  },

  { name: "Gaming", icon: "🎮", count: "Consoles & gaming gear", id: "gaming" },

];

const heroPhrases = ["New stories.", "Fresh finds.", "Smart choices."];

const formatPrice = (price: number) =>

  new Intl.NumberFormat("en-IN", {

    style: "currency",

    currency: "INR",

    maximumFractionDigits: 0,

  }).format(price);

type MinxChatMessage = {

  id: string;

  sender_id: string;

  body: string;

  created_at: string | null;

  is_mine: boolean;

};

type RazorpaySuccess = {

  razorpay_order_id: string;

  razorpay_payment_id: string;

  razorpay_signature: string;

};

declare global {

  interface Window {

    Razorpay?: new (options: Record<string, unknown>) => {

      open: () => void;

      on: (event: string, callback: (response: { error?: { description?: string } }) => void) => void;

    };

  }

}

async function getSupabaseAccessToken(): Promise<string> {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) {
    throw new Error("Please sign in to continue.");
  }
  return session.access_token;
}

export default function HomePage() {

  const [search, setSearch] = useState("");

  const [activeCategory, setActiveCategory] = useState("All items");

  const [favorites, setFavorites] = useState<number[]>([]);

  const [menuOpen, setMenuOpen] = useState(false);

  const [products, setProducts] = useState<MinxListing[]>([]);

  const [loading, setLoading] = useState(true);

  const [apiError, setApiError] = useState("");

  const [authUserEmail, setAuthUserEmail] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [phraseIndex, setPhraseIndex] = useState(0);

  const [heroVideoOpen, setHeroVideoOpen] = useState(false);

  const heroVideoRef = useRef<HTMLVideoElement | null>(null);

  const [chatOpen, setChatOpen] = useState(false);

  const [chatLoading, setChatLoading] = useState(false);

  const [chatSending, setChatSending] = useState(false);

  const [chatError, setChatError] = useState("");

  const [chatConversationId, setChatConversationId] = useState("");

  const [chatMessages, setChatMessages] = useState<MinxChatMessage[]>([]);

  const [chatDraft, setChatDraft] = useState("");

  const [chatListingTitle, setChatListingTitle] = useState("");

  const [sellFormOpen, setSellFormOpen] = useState(false);

  const [sellSubmitting, setSellSubmitting] = useState(false);

  const [sellMessage, setSellMessage] = useState("");

  const [selectedImages, setSelectedImages] = useState<File[]>([]);

  const [imagePreviews, setImagePreviews] = useState<string[]>([]);

  const imagePreviewUrlsRef = useRef<string[]>([]);

  const imageInputRef = useRef<HTMLInputElement>(null);

  const openSellForm = useCallback(() => {

    setSellMessage("");

    setSellFormOpen(true);

  }, []);

  const clearSelectedImages = useCallback(() => {

    imagePreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));

    imagePreviewUrlsRef.current = [];

    setSelectedImages([]);

    setImagePreviews([]);

    if (imageInputRef.current) imageInputRef.current.value = "";

  }, []);

  useEffect(() => {
    if (!heroVideoOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleHeroVideoEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setHeroVideoOpen(false);
    }

    window.addEventListener("keydown", handleHeroVideoEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleHeroVideoEscape);
    };
  }, [heroVideoOpen]);

  useEffect(() => {
    const inlineVideo = heroVideoRef.current;
    if (!inlineVideo) return;

    if (heroVideoOpen) {
      inlineVideo.pause();
      return;
    }

    void inlineVideo.play().catch(() => {
      // Muted autoplay can be restricted by browser settings; the poster remains visible.
    });
  }, [heroVideoOpen]);

  const closeSellForm = useCallback(() => {

    if (sellSubmitting) return;

    setSellFormOpen(false);

    setSellMessage("");

    clearSelectedImages();

  }, [sellSubmitting, clearSelectedImages]);

  useEffect(() => {
    let mounted = true;
    const syncSession = async () => {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (!mounted) return;
      setAuthUserEmail(error ? null : session?.user?.email ?? null);
      setAuthReady(true);
    };
    void syncSession();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setAuthUserEmail(session?.user?.email ?? null);
      setAuthReady(true);
    });
    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      setAuthUserEmail(null);
      setMenuOpen(false);
      window.location.assign("/");
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Unable to sign out.");
    } finally {
      setSigningOut(false);
    }
  }

  useEffect(() => {

    const interval = window.setInterval(() => {

      setPhraseIndex((current) => (current + 1) % heroPhrases.length);

    }, 2800);

    return () => window.clearInterval(interval);

  }, []);

  useEffect(() => {

    if (!sellFormOpen) return;

    const previousOverflow = document.body.style.overflow;

    document.body.style.overflow = "hidden";

    function handleEscape(event: KeyboardEvent) {

      if (event.key === "Escape" && !sellSubmitting) {

        setSellFormOpen(false);

        setSellMessage("");

        clearSelectedImages();

      }

    }

    window.addEventListener("keydown", handleEscape);

    return () => {

      document.body.style.overflow = previousOverflow;

      window.removeEventListener("keydown", handleEscape);

    };

  }, [sellFormOpen, sellSubmitting, clearSelectedImages]);

  useEffect(() => {

    return () => {

      imagePreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));

      imagePreviewUrlsRef.current = [];

    };

  }, []);

  const loadProducts = useCallback(async () => {

    setLoading(true);

    setApiError("");

    try {

      const apiUrl = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");
      const response = await fetch(`${apiUrl}/api/listings?limit=100`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof payload?.detail === "string" ? payload.detail : "Unable to load marketplace listings.");
      }
      const items = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
      setProducts(items as MinxListing[]);

    } catch (error) {

      setApiError(

        error instanceof Error

          ? error.message

          : "Unable to load marketplace listings.",

      );

    } finally {

      setLoading(false);

    }

  }, []);

  useEffect(() => {

    void loadProducts();

  }, [loadProducts]);

  const filteredProducts = useMemo(() => {

    const query = search.trim().toLowerCase();

    return products.filter((product) => {

      const matchesSearch =

        !query ||

        product.title.toLowerCase().includes(query) ||

        product.category.toLowerCase().includes(query) ||

        product.location.toLowerCase().includes(query);

      const matchesCategory =

        activeCategory === "All items" ||

        product.category.toLowerCase() === activeCategory.toLowerCase();

      return matchesSearch && matchesCategory;

    });

  }, [products, search, activeCategory]);

  function toggleFavorite(id: number) {

    setFavorites((current) =>

      current.includes(id)

        ? current.filter((item) => item !== id)

        : [...current, id],

    );

  }

  function scrollToListings() {

    document.getElementById("listings")?.scrollIntoView({

      behavior: "smooth",

      block: "start",

    });

  }

  function handleImageChange(event: React.ChangeEvent<HTMLInputElement>) {

    const files = Array.from(event.target.files ?? []);

    if (files.length === 0) return;

    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (files.length > 20) {
      setSellMessage("Choose up to 20 product photos.");
      event.target.value = "";
      return;
    }

    const invalidFile = files.find((file) => !allowedTypes.includes(file.type));
    if (invalidFile) {
      setSellMessage("Use JPG, PNG or WebP photos only.");
      event.target.value = "";
      return;
    }

    const oversizedFile = files.find((file) => file.size > 5 * 1024 * 1024);
    if (oversizedFile) {
      setSellMessage("Each product photo must be 5 MB or smaller.");
      event.target.value = "";
      return;
    }

    const totalSize = files.reduce((total, file) => total + file.size, 0);
    if (totalSize > 20 * 1024 * 1024) {
      setSellMessage("The combined photo size must be 20 MB or smaller.");
      event.target.value = "";
      return;
    }

    imagePreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    const previews = files.map((file) => URL.createObjectURL(file));
    imagePreviewUrlsRef.current = previews;
    setSelectedImages(files);
    setImagePreviews(previews);
    setSellMessage("");

  }

  async function handleSellSubmit(

    event: React.FormEvent<HTMLFormElement>,

  ) {

    event.preventDefault();

    if (sellSubmitting) return;

    const form = event.currentTarget;

    if (!form.reportValidity()) return;

    let accessToken: string;
    try {
      accessToken = await getSupabaseAccessToken();
    } catch {
      setSellMessage("Please sign in to publish a listing.");
      window.location.assign("/auth");
      return;
    }

    const formData = new FormData(form);

    const title = String(formData.get("title") ?? "").trim();

    const categoryId = String(formData.get("category_id") ?? "");

    const price = Number(formData.get("price"));

    const condition = String(formData.get("condition") ?? "Good");

    const location = String(formData.get("location") ?? "").trim();

    const description = String(formData.get("description") ?? "").trim();

    if (selectedImages.length < 1 || selectedImages.length > 20) {

      setSellMessage("Please select between 1 and 20 product photos.");

      return;

    }

    if (title.length < 3 || !categoryId || !Number.isFinite(price) || price <= 0 ||

        !location || description.length < 10) {

      setSellMessage("Please check all fields and try again.");

      return;

    }

    setSellSubmitting(true);

    setSellMessage("Preparing secure checkout…");

    try {

      const apiUrl = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

      const uploadData = new FormData();

      uploadData.append("title", title);

      uploadData.append("category_id", categoryId);

      uploadData.append("price", String(price));

      uploadData.append("condition", condition);

      uploadData.append("location", location);

      uploadData.append("description", description);

      // FastAPI expects the multipart field to be named `images` (list[UploadFile]).

      selectedImages.forEach((image) => uploadData.append("images", image));

      const checkoutResponse = await fetch(`${apiUrl}/api/listings/checkout`, {

        method: "POST",

        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },

        body: uploadData,

      });

      const checkout = await checkoutResponse.json().catch(() => null);

      if (!checkoutResponse.ok) {

        throw new Error(typeof checkout?.detail === "string" ? checkout.detail : "Unable to start listing checkout.");

      }

      if (!checkout?.key_id || !checkout?.order_id || !checkout?.amount) {

        throw new Error("The payment service returned an incomplete checkout response.");

      }

      const loadRazorpay = () => new Promise<boolean>((resolve) => {

        if (window.Razorpay) return resolve(true);

        const existing = document.querySelector<HTMLScriptElement>('script[data-minx-razorpay="true"]');

        if (existing) {

          existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)), { once: true });

          existing.addEventListener("error", () => resolve(false), { once: true });

          return;

        }

        const script = document.createElement("script");

        script.src = "https://checkout.razorpay.com/v1/checkout.js";

        script.async = true;

        script.dataset.minxRazorpay = "true";

        script.onload = () => resolve(Boolean(window.Razorpay));

        script.onerror = () => resolve(false);

        document.body.appendChild(script);

      });

      const razorpayReady = await loadRazorpay();

      if (!razorpayReady || !window.Razorpay) {

        throw new Error("Unable to load Razorpay Checkout. Please check your connection and retry.");

      }

      setSellMessage("Complete the ₹79 listing fee payment in the secure Razorpay window.");

      const RazorpayConstructor = window.Razorpay;

      const options = {

        key: checkout.key_id,

        amount: checkout.amount,

        currency: checkout.currency || "INR",

        name: "MINX Marketplace",

        description: "Listing review fee",

        order_id: checkout.order_id,

        theme: { color: "#a2f30b" },

        handler: async (payment: RazorpaySuccess) => {

          try {

            const verifyResponse = await fetch(`${apiUrl}/api/payments/verify`, {

              method: "POST",

              headers: {

                Authorization: `Bearer ${accessToken}`,

                "Content-Type": "application/json",

                Accept: "application/json",

              },

              body: JSON.stringify(payment),

            });

            const verified = await verifyResponse.json().catch(() => null);

            if (!verifyResponse.ok) {

              throw new Error(typeof verified?.detail === "string" ? verified.detail : "Payment verification failed.");

            }

            setSellMessage("Payment verified. Your advertisement is submitted for admin review.");

            form.reset();

            clearSelectedImages();

            await loadProducts();

            window.setTimeout(() => {

              setSellFormOpen(false);

              setSellMessage("");

            }, 1800);

          } catch (error) {

            setSellMessage(error instanceof Error ? error.message : "Payment verification failed. Contact MINX support if money was deducted.");

          } finally {

            setSellSubmitting(false);

          }

        },

        modal: {

          ondismiss: () => {

            setSellSubmitting(false);

            setSellMessage("Checkout closed. Your listing has not been submitted; you can try again.");

          },

        },

      };

      const razorpay = new RazorpayConstructor(options);

      razorpay.on("payment.failed", (event) => {

        setSellSubmitting(false);

        setSellMessage(event.error?.description || "Payment failed. Please try again.");

      });

      razorpay.open();

    } catch (error) {

      setSellMessage(error instanceof Error ? error.message : "Could not connect to the server. Check that the backend is running.");

      setSellSubmitting(false);

    }

  }

  async function openProductChat(product: MinxListing) {

    let accessToken: string;
    try {
      accessToken = await getSupabaseAccessToken();
    } catch {
      window.alert("Please sign in to contact the seller.");
      window.location.assign("/auth");
      return;
    }

    setChatOpen(true);

    setChatLoading(true);

    setChatError("");

    setChatMessages([]);

    setChatListingTitle(product.title);

    setChatConversationId("");

    try {

      const apiUrl = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

      const response = await fetch(`${apiUrl}/api/conversations`, {

        method: "POST",

        headers: {

          Authorization: `Bearer ${accessToken}`,

          "Content-Type": "application/json",

          Accept: "application/json",

        },

        body: JSON.stringify({ listing_id: product.id }),

      });

      const result = await response.json().catch(() => null);

      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Unable to open this conversation.");

      const conversationId = String(result?.conversation?.id ?? "");

      if (!conversationId) throw new Error("The server did not return a conversation ID.");

      setChatConversationId(conversationId);

      const messagesResponse = await fetch(`${apiUrl}/api/conversations/${conversationId}/messages?limit=50`, {

        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },

        cache: "no-store",

      });

      const messagesResult = await messagesResponse.json().catch(() => null);

      if (!messagesResponse.ok) throw new Error(typeof messagesResult?.detail === "string" ? messagesResult.detail : "Unable to load messages.");

      setChatMessages(Array.isArray(messagesResult?.items) ? messagesResult.items : []);

    } catch (error) {

      setChatError(error instanceof Error ? error.message : "Unable to open chat.");

    } finally {

      setChatLoading(false);

    }

  }

  async function sendChatMessage(event: React.FormEvent<HTMLFormElement>) {

    event.preventDefault();

    const body = chatDraft.trim();
    if (!body || !chatConversationId || chatSending) return;

    let accessToken: string;
    try {
      accessToken = await getSupabaseAccessToken();
    } catch {
      setChatError("Your session has expired. Please sign in again.");
      window.location.assign("/auth");
      return;
    }

    setChatSending(true);

    setChatError("");

    try {

      const apiUrl = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

      const response = await fetch(`${apiUrl}/api/conversations/${chatConversationId}/messages`, {

        method: "POST",

        headers: {

          Authorization: `Bearer ${accessToken}`,

          "Content-Type": "application/json",

          Accept: "application/json",

        },

        body: JSON.stringify({ body }),

      });

      const result = await response.json().catch(() => null);

      if (!response.ok) throw new Error(typeof result?.detail === "string" ? result.detail : "Unable to send message.");

      if (result?.message) setChatMessages((current) => [...current, result.message]);

      setChatDraft("");

    } catch (error) {

      setChatError(error instanceof Error ? error.message : "Unable to send message.");

    } finally {

      setChatSending(false);

    }

  }

  return (

    <main className="minx-app">

      <div className="announcement">

        <div className="announcement-track">

          {[1, 2].map((copy) => (

            <div className="announcement-group" key={copy}>

              <span className="announcement-dot" />

              <span>YOUR NEXT GREAT FIND IS CLOSER THAN YOU THINK</span>

              <ArrowUpRight size={13} />

              <span className="announcement-divider">✦</span>

              <span>GIVE GREAT FINDS A NEW HOME</span>

              <ArrowUpRight size={13} />

              <span className="announcement-divider">✦</span>

              <span>BETTER DEALS. SMARTER CHOICES.</span>

              <ArrowUpRight size={13} />

            </div>

          ))}

        </div>

      </div>

      <header className="site-header">

        <a className="brand" href="#" aria-label="MINX home">

          <span className="brand-mark">M</span>

          <span>

            MINX<span className="brand-period">.</span>

          </span>

        </a>

        <nav className={`main-nav ${menuOpen ? "nav-open" : ""}`}>

          <a href="#categories" onClick={() => setMenuOpen(false)}>

            Explore

          </a>

          <a href="#listings" onClick={() => setMenuOpen(false)}>

            Marketplace

          </a>

          <a href="#how-it-works" onClick={() => setMenuOpen(false)}>

            How it works

          </a>

          {authReady && authUserEmail && (
            <a
              href="/messages"
              onClick={() => setMenuOpen(false)}
              aria-label="Open MINX messages"
              style={{ display: "inline-flex", alignItems: "center", gap: 7 }}
            >
              <MessageCircle size={14} />
              Messages
            </a>
          )}

        </nav>

        <div className="header-actions">

          <button

            type="button"

            className="location-button"

            onClick={() => {

              const place = window.prompt("Enter your city or area:");

              if (place?.trim()) {

                setSearch(place.trim());

                scrollToListings();

              }

            }}

          >

            <MapPin size={15} />

            <span>India</span>

            <ChevronDown size={14} />

          </button>
          {!authReady ? (
            <span className="minx-auth-link" aria-label="Checking account session">Loading…</span>
          ) : authUserEmail ? (
            <>
              <a href="/seller" className="minx-auth-link" title={authUserEmail}>
                <UserRound size={15} /> My Account
              </a>
              <button type="button" className="minx-auth-link" onClick={() => void handleSignOut()} disabled={signingOut}>
                <LogOut size={15} /> {signingOut ? "Signing out…" : "Log out"}
              </button>
            </>
          ) : (
            <>
              <a href="/auth" className="minx-auth-link">Sign in</a>
              <a href="/auth" className="minx-auth-link minx-auth-link-primary">Create account</a>
            </>
          )}

          <button

            type="button"

            className="sell-button"

            onClick={openSellForm}

          >

            <span>Sell an item</span>

            <ArrowUpRight size={16} />

          </button>

          <button

            type="button"

            className="mobile-menu-button"

            aria-label={menuOpen ? "Close menu" : "Open menu"}

            aria-expanded={menuOpen}

            onClick={() => setMenuOpen((open) => !open)}

          >

            {menuOpen ? <X size={21} /> : <Menu size={21} />}

          </button>

        </div>

      </header>

      <section className="hero-section">

        <div className="hero-grid-pattern" />

        <div className="hero-copy">

          <div className="eyebrow">

            <Sparkles size={14} />

            THE SMARTER WAY TO SECOND-HAND

          </div>

          <h1 className="hero-headline">

            <span className="headline-line headline-line-one">

              Good stuff.

            </span>

            <span className="headline-line headline-line-two">

              Better prices.

            </span>

            <span className="headline-line headline-rotating">

              <span

                key={phraseIndex}

                className="rotating-phrase"

                aria-live="polite"

              >

                {heroPhrases[phraseIndex]}

              </span>

              <span className="headline-cursor" aria-hidden="true" />

            </span>

          </h1>

          <p className="hero-description">

            The things you want. The deals you love. Discover pre-loved finds

            and give great stuff a second life with MINX.

          </p>

          <div className="hero-buttons">

            <button

              type="button"

              className="primary-cta"

              onClick={scrollToListings}

            >

              Explore marketplace

              <ArrowRight size={17} />

            </button>

            <a className="secondary-cta" href="#how-it-works">

              How MINX works <ArrowDownRight size={16} />

            </a>

          </div>

          <div className="hero-proof">

            <div className="proof-avatars" aria-hidden="true">

              <span><MessageCircle size={13} /></span>

            </div>

            <div>

              <div className="proof-stars">DIRECT CHAT</div>

              <p>Connect with sellers about a listing</p>

            </div>

          </div>

        </div>

        <div className="hero-visual">

          <div className="visual-orbit orbit-one" />

          <div className="visual-orbit orbit-two" />

          <div className="floating-label label-top">

            <span className="label-icon">

              <Zap size={15} />

            </span>

            <span>

              <strong>Smart deals</strong>

              <small>More value, less spend</small>

            </span>

          </div>

          <button
            type="button"
            aria-label="Open the MINX hero video in a larger view"
            aria-haspopup="dialog"
            onClick={() => setHeroVideoOpen(true)}
            style={{
              position: "relative",
              zIndex: 2,
              display: "block",
              width: "min(86vw, 420px)",
              aspectRatio: "1 / 1",
              padding: 7,
              overflow: "hidden",
              border: "1px solid rgba(192, 255, 116, 0.66)",
              borderRadius: "50%",
              background: "linear-gradient(145deg, rgba(214, 255, 142, 0.58), rgba(84, 135, 31, 0.18) 38%, rgba(8, 12, 7, 0.96) 76%)",
              boxShadow: "0 0 0 1px rgba(162, 243, 11, 0.16), 0 0 28px 5px rgba(162, 243, 11, 0.18), 0 0 82px 18px rgba(91, 185, 42, 0.17), 0 30px 90px rgba(0, 0, 0, 0.72), inset 0 0 30px rgba(185, 255, 57, 0.12)",
              cursor: "zoom-in",
              transition: "transform 450ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 450ms ease",
            }}
          >
            <span
              style={{
                position: "relative",
                display: "block",
                width: "100%",
                height: "100%",
                overflow: "hidden",
                borderRadius: "50%",
                background: "#030503",
                boxShadow: "inset 0 0 48px rgba(0, 0, 0, 0.72)",
              }}
            >
              <video
                ref={heroVideoRef}
                aria-label="MINX neon orb brand animation"
                autoPlay
                muted
                loop
                playsInline
                preload="auto"
                poster="/minx-hero-orb-poster.jpg"
                style={{
                  display: "block",
                  width: "100%",
                  height: "100%",
                  borderRadius: "50%",
                  objectFit: "cover",
                  objectPosition: "center",
                  pointerEvents: "none",
                }}
              >
                <source src="/minx-hero-orb.mp4" type="video/mp4" />
                Your browser does not support the video element.
              </video>
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: "50%",
                  background: "linear-gradient(180deg, rgba(3, 6, 3, 0.02) 48%, rgba(3, 7, 3, 0.74) 100%), radial-gradient(circle at 50% 48%, transparent 48%, rgba(162, 243, 11, 0.09) 100%)",
                  boxShadow: "inset 0 0 55px rgba(0, 0, 0, 0.5)",
                  pointerEvents: "none",
                }}
              />
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: "11%",
                  left: 0,
                  color: "#d9ff9c",
                  fontSize: "clamp(8px, 0.85vw, 10px)",
                  fontWeight: 900,
                  letterSpacing: "0.24em",
                  textAlign: "center",
                  textShadow: "0 2px 14px rgba(0, 0, 0, 0.9)",
                  pointerEvents: "none",
                }}
              >
                DISCOVER · CONNECT · REHOME
              </span>
            </span>
          </button>

          <div className="floating-label label-bottom">

            <span className="label-check">

              <Check size={15} />

            </span>

            <span>

              <strong>Ready for round two</strong>

              <small>Give great finds a new home</small>

            </span>

          </div>

          <div className="visual-caption">DISCOVER · CONNECT · REHOME — MINX</div>

        </div>

        <div className="hero-bottom-note">

          <span className="live-dot" />

          DISCOVER SOMETHING DIFFERENT

          <span className="note-divider" />

          BUY BETTER. LIVE BETTER.

        </div>

      </section>

      <section className="trust-strip" id="how-it-works">

        <div className="trust-item">

          <MessageCircle size={20} />

          <span>

            <strong>Talk directly with sellers</strong>

            <small>Ask questions and discuss the deal</small>

          </span>

        </div>

        <div className="trust-item">

          <Tag size={20} />

          <span>

            <strong>Deals worth finding</strong>

            <small>Discover pre-loved value</small>

          </span>

        </div>

        <div className="trust-item">

          <Zap size={20} />

          <span>

            <strong>Less waste, more value</strong>

            <small>Give good things a second life</small>

          </span>

        </div>

      </section>

      <section className="categories-section" id="categories">

        <div className="section-heading">

          <div>

            <div className="eyebrow section-eyebrow">YOUR NEXT OBSESSION</div>

            <h2>

              Explore <span>by category.</span>

            </h2>

          </div>

          <p>Different finds. Different stories. One place.</p>

        </div>

        <div className="category-grid">

          {categories.map((category, index) => (

            <button

              type="button"

              className={`category-card category-card-${index + 1}`}

              key={category.name}

              onClick={() => {

                setActiveCategory(category.name);

                scrollToListings();

              }}

            >

              <span className="category-icon">{category.icon}</span>

              <span className="category-info">

                <strong>{category.name}</strong>

                <small>{category.count}</small>

              </span>

              <ArrowUpRight className="category-arrow" size={17} />

            </button>

          ))}

        </div>

      </section>

      <section className="listings-section" id="listings">

        <div className="section-heading listings-heading">

          <div>

            <div className="eyebrow section-eyebrow">

              GOOD FINDS, RIGHT NOW

            </div>

            <h2>

              Fresh on <span>MINX.</span>

            </h2>

          </div>

          <span className="listing-count">

            {loading

              ? "LOADING"

              : `${String(filteredProducts.length).padStart(2, "0")} ITEMS`}

          </span>

        </div>

        <div className="marketplace-toolbar">

          <label className="marketplace-search">

            <Search size={19} />

            <input

              value={search}

              onChange={(event) => setSearch(event.target.value)}

              placeholder="Search mobiles, sneakers, headphones..."

              aria-label="Search listings"

            />

            {search && (

              <button

                type="button"

                className="clear-search"

                onClick={() => setSearch("")}

                aria-label="Clear search"

              >

                <X size={15} />

              </button>

            )}

          </label>

          <button

            type="button"

            className="filter-button"

            onClick={() => {

              setActiveCategory("All items");

              setSearch("");

            }}

          >

            <SlidersHorizontal size={16} />

            Reset filters

          </button>

        </div>

        <div className="filter-chips">

          {["All items", ...categories.map((item) => item.name)].map(

            (category) => (

              <button

                type="button"

                key={category}

                className={`filter-chip ${

                  activeCategory === category ? "filter-chip-active" : ""

                }`}

                onClick={() => setActiveCategory(category)}

              >

                {category}

              </button>

            ),

          )}

        </div>

        {loading ? (

          <div className="empty-state" role="status">

            <Search size={30} />

            <h3>Finding good stuff...</h3>

            <p>Loading the latest listings from MINX.</p>

          </div>

        ) : apiError ? (

          <div className="empty-state" role="alert">

            <X size={30} />

            <h3>We couldn&apos;t load the marketplace.</h3>

            <p>{apiError}</p>

            <button

              type="button"

              className="primary-cta"

              onClick={() => void loadProducts()}

            >

              Try again <ArrowRight size={16} />

            </button>

          </div>

        ) : filteredProducts.length > 0 ? (

          <div className="product-grid">

            {filteredProducts.map((product) => {

              const isFavorite = favorites.includes(product.id);

              return (

                <article className="product-card" key={product.id}>

                  <div className={`product-image ${product.color}`}>

                    {product.image ? (

                      <img

                        src={product.image || undefined}

                        alt={product.title}

                        loading="lazy"

                      />

                    ) : (

                      <div

                        className="product-image-placeholder"

                        role="img"

                        aria-label={`No image available for ${product.title}`}

                      >

                        <span>MINX.</span>

                        <small>IMAGE COMING SOON</small>

                      </div>

                    )}

                    <span className="product-tag">{product.tag}</span>

                    <button

                      type="button"

                      className={`favorite-button ${

                        isFavorite ? "favorite-active" : ""

                      }`}

                      onClick={() => toggleFavorite(product.id)}

                      aria-label={

                        isFavorite

                          ? `Remove ${product.title} from favorites`

                          : `Add ${product.title} to favorites`

                      }

                    >

                      <Heart

                        size={18}

                        fill={isFavorite ? "currentColor" : "none"}

                      />

                    </button>

                    <span className="condition-badge">

                      {product.condition}

                    </span>

                  </div>

                  <div className="product-details">

                    <div className="product-category">{product.category}</div>

                    <h3>{product.title}</h3>

                    <div className="product-price-row">

                      <strong>{formatPrice(product.price)}</strong>

                      <del>{formatPrice(product.oldPrice)}</del>

                    </div>

                    <div className="product-meta">

                      <span>

                        <MapPin size={13} />

                        {product.location}

                      </span>

                      <span>{product.time}</span>

                    </div>

                    <a

                      href={`/listing/${product.id}`}

                      className="product-details-link"

                      style={{

                        display: "inline-flex",

                        width: "100%",

                        alignItems: "center",

                        justifyContent: "space-between",

                        gap: 10,

                        margin: "4px 0 10px",

                        padding: "10px 0",

                        borderTop: "1px solid rgba(255,255,255,0.08)",

                        color: "#b9ff39",

                        fontSize: 11,

                        fontWeight: 800,

                        textDecoration: "none",

                      }}

                    >

                      View full details <ArrowUpRight size={15} />

                    </a>

                    <button

                      type="button"

                      className="product-contact"

                      onClick={() => void openProductChat(product)}

                    >

                      Message seller <MessageCircle size={15} />

                    </button>

                  </div>

                </article>

              );

            })}

          </div>

        ) : (

          <div className="empty-state">

            <Search size={30} />

            <h3>No matching finds yet.</h3>

            <p>Try a different search or choose another category.</p>

            <button

              type="button"

              className="primary-cta"

              onClick={() => {

                setSearch("");

                setActiveCategory("All items");

              }}

            >

              Show all items <ArrowRight size={16} />

            </button>

          </div>

        )}

        <div className="listing-footer">

          <p>GOOD FINDS DON&apos;T STAY LONG.</p>

          <button

            type="button"

            className="text-link"

            onClick={() => {

              setActiveCategory("All items");

              setSearch("");

            }}

          >

            Explore all finds <ArrowRight size={16} />

          </button>

        </div>

      </section>

      <section className="sell-banner">

        <div className="sell-banner-glow" />

        <div className="sell-banner-copy">

          <div className="eyebrow">

            <Sparkles size={14} /> YOUR STUFF HAS A SECOND STORY

          </div>

          <h2>

            Make space.

            <br />

            <span>Make someone&apos;s day.</span>

          </h2>

          <p>

            That thing you don&apos;t use anymore? Someone else might be looking

            for exactly that.

          </p>

          <button

            type="button"

            className="sell-banner-button"

            onClick={openSellForm}

          >

            Start selling <ArrowUpRight size={17} />

          </button>

        </div>

        <div className="sell-banner-art" aria-hidden="true">

          <div className="sell-art-ring" />

          <div className="sell-art-circle">M</div>

          <span className="sell-art-star">✳</span>

          <span className="sell-art-plus">+</span>

          <span className="sell-art-caption">PASS IT ON.</span>

        </div>

      </section>

      {heroVideoOpen && (
        <div
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setHeroVideoOpen(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10050,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "24px 16px",
            overflowY: "auto",
            background: "radial-gradient(circle at 50% 45%, rgba(75, 135, 33, 0.20), transparent 42%), rgba(2, 4, 2, 0.91)",
            backdropFilter: "blur(24px)",
            WebkitBackdropFilter: "blur(24px)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="minx-hero-video-title"
            onMouseDown={(event) => event.stopPropagation()}
            style={{
              position: "relative",
              display: "flex",
              width: "min(100%, 820px)",
              flexDirection: "column",
              alignItems: "center",
              gap: 18,
              padding: "34px 12px 18px",
              textAlign: "center",
            }}
          >
            <button
              type="button"
              onClick={() => setHeroVideoOpen(false)}
              aria-label="Close expanded MINX video"
              style={{
                position: "absolute",
                top: 0,
                right: 4,
                zIndex: 3,
                display: "grid",
                width: 44,
                height: 44,
                placeItems: "center",
                border: "1px solid rgba(185, 255, 57, 0.32)",
                borderRadius: "50%",
                background: "rgba(12, 18, 9, 0.88)",
                color: "#d8ff9b",
                boxShadow: "0 0 24px rgba(162, 243, 11, 0.14)",
              }}
            >
              <X size={20} />
            </button>

            <p
              id="minx-hero-video-title"
              style={{
                margin: 0,
                color: "#c9ff82",
                fontSize: 11,
                fontWeight: 900,
                letterSpacing: "0.28em",
              }}
            >
              MINX · GOOD FINDS, NEW STORIES
            </p>

            <div
              style={{
                width: "min(82vw, 680px)",
                aspectRatio: "1 / 1",
                overflow: "hidden",
                border: "2px solid rgba(185, 255, 57, 0.52)",
                borderRadius: "50%",
                background: "#030503",
                boxShadow: "0 0 0 1px rgba(185, 255, 57, 0.16), 0 0 45px 10px rgba(162, 243, 11, 0.24), 0 0 150px 35px rgba(69, 151, 35, 0.20), 0 38px 110px rgba(0, 0, 0, 0.82)",
              }}
            >
              <video
                autoPlay
                muted
                loop
                playsInline
                controls
                preload="auto"
                poster="/minx-hero-orb-poster.jpg"
                aria-label="Expanded MINX neon orb video"
                style={{
                  display: "block",
                  width: "100%",
                  height: "100%",
                  borderRadius: "50%",
                  objectFit: "cover",
                }}
              >
                <source src="/minx-hero-orb.mp4" type="video/mp4" />
                Your browser does not support the video element.
              </video>
            </div>

            <p
              style={{
                margin: 0,
                color: "rgba(236, 255, 216, 0.76)",
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: "0.24em",
              }}
            >
              DISCOVER · CONNECT · REHOME
            </p>
          </section>
        </div>
      )}

      {sellFormOpen && (

        <div

          className="sell-modal-backdrop"

          onMouseDown={(event) => {

            if (event.target === event.currentTarget) closeSellForm();

          }}

        >

          <section

            className="sell-modal"

            role="dialog"

            aria-modal="true"

            aria-labelledby="sell-modal-title"

          >

            <button

              type="button"

              className="sell-modal-close"

              onClick={closeSellForm}

              aria-label="Close listing form"

              disabled={sellSubmitting}

            >

              <X size={19} />

            </button>

            <p className="sell-modal-eyebrow">SELL ON MINX</p>

            <h2 id="sell-modal-title">Give it a new story.</h2>

            <p className="sell-modal-description">

              Share a few details about your item to get your listing ready.

            </p>

            <form className="sell-form" onSubmit={handleSellSubmit}>

              <label>

                Item title

                <input

                  name="title"

                  type="text"

                  required

                  minLength={3}

                  maxLength={120}

                  placeholder="e.g. iPhone 14, barely used"

                />

              </label>

              <label>

                Product photos (1–20)

                <input
                  ref={imageInputRef}
                  name="images"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  required
                  onChange={handleImageChange}
                />

                <small>
                  Choose 1–20 JPG, PNG or WebP photos. Maximum 5 MB per photo and 20 MB combined. The ₹79 advertisement fee is charged once per listing.
                </small>

                {imagePreviews.length > 0 && (
                  <div className="sell-image-preview-grid">
                    {imagePreviews.map((preview, index) => (
                      <div className="sell-image-preview" key={preview}>
                        <img src={preview} alt={`Product photo preview ${index + 1}`} />
                        <div className="sell-image-preview-info">
                          <strong>{selectedImages[index]?.name}</strong>
                          <small>{selectedImages[index] ? `${(selectedImages[index].size / 1024 / 1024).toFixed(2)} MB` : ""}</small>
                        </div>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={clearSelectedImages}
                      disabled={sellSubmitting}
                    >
                      Remove all photos
                    </button>
                  </div>
                )}

              </label>

              <label>

                Category

                <select name="category_id" required defaultValue="">

                  <option value="" disabled>

                    Select a category

                  </option>

                  {categories.map((category) => (

                    <option key={category.id} value={category.id}>

                      {category.name}

                    </option>

                  ))}

                </select>

              </label>

              <div className="sell-form-row">

                <label>

                  Price (₹)

                  <input

                    name="price"

                    type="number"

                    min="1"

                    max="100000000"

                    step="1"

                    required

                    placeholder="2500"

                  />

                </label>

                <label>

                  Condition

                  <select name="condition" required defaultValue="Good">

                    <option value="New">New</option>

                    <option value="Like New">Like New</option>

                    <option value="Good">Good</option>

                    <option value="Fair">Fair</option>

                  </select>

                </label>

              </div>

              <label>

                Location

                <input

                  name="location"

                  type="text"

                  required

                  minLength={2}

                  maxLength={120}

                  placeholder="e.g. Bobbili, Andhra Pradesh"

                />

              </label>

              <label>

                Description

                <textarea

                  name="description"

                  required

                  minLength={10}

                  maxLength={2000}

                  rows={4}

                  placeholder="Describe the item, its features and condition..."

                />

              </label>

              <button

                className="sell-form-submit"

                type="submit"

                disabled={sellSubmitting}

              >

                {sellSubmitting ? "Saving listing..." : "Publish listing"}

                <ArrowUpRight size={17} />

              </button>

              {sellMessage && (

                <p className="sell-form-message" role="status">

                  {sellMessage}

                </p>

              )}

              <p className="sell-form-footnote">

                A ₹79 listing fee is collected through Razorpay. After successful

                payment, your advertisement is submitted for admin review.

              </p>

            </form>

          </section>

        </div>

      )}

      {chatOpen && (

        <div className="minx-chat-backdrop" role="presentation" onMouseDown={(event) => {

          if (event.target === event.currentTarget) setChatOpen(false);

        }}>

          <section className="minx-chat-dialog" role="dialog" aria-modal="true" aria-labelledby="minx-chat-title">

            <header className="minx-chat-header">

              <div>

                <p>MINX MESSAGES</p>

                <h2 id="minx-chat-title">{chatListingTitle}</h2>

              </div>

              <button type="button" onClick={() => setChatOpen(false)} aria-label="Close chat"><X size={19} /></button>

            </header>

            <div className="minx-chat-messages" aria-live="polite">

              {chatLoading ? <p className="minx-chat-state">Loading conversation…</p> :

                chatError && !chatConversationId ? <p className="minx-chat-error">{chatError}</p> :

                chatMessages.length === 0 ? <p className="minx-chat-state">Start the conversation. Ask about the item, condition or pickup.</p> :

                chatMessages.map((message) => (

                  <div key={message.id} className={`minx-chat-bubble ${message.is_mine ? "mine" : "theirs"}`}>

                    <p>{message.body}</p>

                    <time>{message.created_at ? new Date(message.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" }) : "Just now"}</time>

                  </div>

                ))}

            </div>

            {chatError && chatConversationId && <p className="minx-chat-error">{chatError}</p>}

            <form className="minx-chat-compose" onSubmit={sendChatMessage}>

              <input value={chatDraft} onChange={(event) => setChatDraft(event.target.value)} placeholder="Write a message…" maxLength={2000} disabled={!chatConversationId || chatLoading || chatSending} />

              <button type="submit" aria-label="Send message" disabled={!chatDraft.trim() || !chatConversationId || chatSending}><Send size={17} /></button>

            </form>

            <p className="minx-chat-footnote">Keep payments and conversations safe. Never share OTPs or passwords.</p>

          </section>

        </div>

      )}

      <footer className="site-footer">

        <a className="brand footer-brand" href="#">

          <span className="brand-mark">M</span>

          <span>

            MINX<span className="brand-period">.</span>

          </span>

        </a>

        <p>GOOD FINDS DESERVE A SECOND LIFE.</p>

        <span className="footer-copyright">

          © {new Date().getFullYear()} MINX Marketplace

        </span>

      </footer>

    </main>

  );

}
