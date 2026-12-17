
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000"
).replace(/\/+$/, "");

// --------------------------------------------------
// TYPES
// --------------------------------------------------

export interface MinxCategory {
  id: string;
  name: string;
}

export interface MinxListing {
  id: number;
  title: string;
  description?: string;
  category: string;
  category_id: string;
  price: number;
  oldPrice: number;
  condition: string;
  location: string;
  time: string;
  image: string;
  color: string;
  tag: string;
}

export interface ListingsResponse {
  items: MinxListing[];
  total: number;
  count: number;
  limit?: number;
  offset?: number;
}

export interface ListingsQuery {
  search?: string;
  category?: string;
  limit?: number;
  offset?: number;
}

export interface MinxConversation {
  id: string;
  listing_id: string;
  buyer_id: string;
  seller_id: string;
  listing_title: string;
  listing_price?: number | null;
  my_role?: "buyer" | "seller";
  other_party_name?: string | null;
  last_message?: string | null;
  last_message_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface MinxMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: string | null;
  is_mine: boolean;
}

export interface ConversationsResponse {
  items: MinxConversation[];
  count: number;
}

export interface MessagesResponse {
  items: MinxMessage[];
  count: number;
}

export interface CreateConversationResponse {
  conversation: {
    id: string;
    listing_id: string;
    buyer_id: string;
    seller_id: string;
    listing_title: string;
    created_at?: string | null;
    updated_at?: string | null;
  };
}

export interface SendMessageResponse {
  message: MinxMessage;
}

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

async function getSupabaseAccessToken(): Promise<string> {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();

  if (error || !session?.access_token) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  return session.access_token;
}

// --------------------------------------------------
// API REQUEST HANDLER
// --------------------------------------------------

async function apiRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const accessToken = await getSupabaseAccessToken();

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const detail =
      payload && typeof payload.detail === "string"
        ? payload.detail
        : `${response.status} ${response.statusText}`;

    throw new Error(`MINX API request failed: ${detail}`);
  }

  return payload as T;
}

// --------------------------------------------------
// CATEGORIES
// --------------------------------------------------

interface CategoriesPayload {
  items?: MinxCategory[];
}

export async function getCategories(): Promise<MinxCategory[]> {
  const result = await apiRequest<
    CategoriesPayload | MinxCategory[]
  >("/api/categories");

  return Array.isArray(result) ? result : result.items ?? [];
}

// --------------------------------------------------
// MARKETPLACE LISTINGS
// --------------------------------------------------

interface ListingsPayload {
  items?: MinxListing[];
  total?: number;
  count?: number;
  limit?: number;
  offset?: number;
}

export async function getListings(
  query: ListingsQuery = {},
): Promise<ListingsResponse> {
  const params = new URLSearchParams();

  if (query.search?.trim()) {
    params.set("search", query.search.trim());
  }

  if (query.category?.trim()) {
    params.set("category", query.category.trim());
  }

  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }

  if (query.offset !== undefined) {
    params.set("offset", String(query.offset));
  }

  const queryString = params.toString();

  const path = queryString
    ? `/api/listings?${queryString}`
    : "/api/listings";

  const result = await apiRequest<ListingsPayload>(path);

  const items = result.items ?? [];

  return {
    items,
    total: result.total ?? result.count ?? items.length,
    count: result.count ?? items.length,
    limit: result.limit ?? query.limit,
    offset: result.offset ?? query.offset,
  };
}

// --------------------------------------------------
// BUYER–SELLER CONVERSATIONS
// --------------------------------------------------

/**
 * Create a conversation or retrieve an existing one
 * for the selected marketplace listing.
 */
export async function createOrGetConversation(
  listingId: number,
): Promise<CreateConversationResponse> {
  return apiRequest<CreateConversationResponse>(
    "/api/conversations",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        listing_id: listingId,
      }),
    },
  );
}

/**
 * Retrieve all conversations belonging to
 * the currently signed-in user.
 */
export async function getConversations(): Promise<ConversationsResponse> {
  return apiRequest<ConversationsResponse>("/api/conversations");
}

/**
 * Retrieve messages for a conversation.
 */
export async function getConversationMessages(
  conversationId: string,
  limit = 50,
  before?: string,
): Promise<MessagesResponse> {
  const params = new URLSearchParams();

  params.set("limit", String(limit));

  if (before) {
    params.set("before", before);
  }

  return apiRequest<MessagesResponse>(
    `/api/conversations/${encodeURIComponent(
      conversationId,
    )}/messages?${params.toString()}`,
  );
}

/**
 * Send an internal MINX message.
 */
export async function sendConversationMessage(
  conversationId: string,
  body: string,
): Promise<SendMessageResponse> {
  const message = body.trim();

  if (!message) {
    throw new Error("Message cannot be empty.");
  }

  return apiRequest<SendMessageResponse>(
    `/api/conversations/${encodeURIComponent(
      conversationId,
    )}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        body: message,
      }),
    },
  );
}

// --------------------------------------------------
// API HEALTH
// --------------------------------------------------

export async function checkApiHealth(): Promise<boolean> {
  try {
    const result = await apiRequest<{
      status?: string;
      database?: string;
    }>("/api/health");

    return (
      result.status === "ok" &&
      result.database === "connected"
    );
  } catch {
    return false;
  }
}

// --------------------------------------------------
// API CONFIGURATION
// --------------------------------------------------

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}
