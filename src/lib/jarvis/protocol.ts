import { MOOD_IDS } from "../cycle";

/**
 * Everything the phone and the /api/jarvis server agree on: the Gemini content
 * shape, the context the phone sends along, the tools, and the stream events.
 */

/* ---------- Gemini content (kept opaque so thought signatures survive) ---------- */

export interface Part {
  text?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  thoughtSignature?: string;
  thought?: boolean;
  [k: string]: unknown;
}

export interface Content {
  role: "user" | "model";
  parts: Part[];
}

/** One function call in a model turn, numbered so results can be matched back. */
export interface ToolCall {
  index: number;
  id?: string;
  name: ToolName;
  args: Record<string, unknown>;
}

/* ---------- What the phone tells Jarvis on every message ---------- */

export interface JarvisContext {
  now: string; // ISO with offset
  timezone: string;
  cycle: null | {
    phase: string;
    day: number;
    cycleLength: number;
    onPeriod: boolean;
    periodDay?: number;
    nextPeriod: string;
    daysUntilNext: number;
    ovulation: string;
    fertileWindow: string;
  };
  today: { pain?: number; moods?: string[] };
  canCall: boolean;
  /** True on the Android app, which can run Help mode (siren, flashlight, live location to him). */
  helpMode?: boolean;
}

/* ---------- Tools ---------- */

export type ToolName =
  | "call_engineer"
  | "get_location"
  | "send_to_engineer"
  | "web_search"
  | "gita_wisdom"
  | "show_date_plan"
  | "recommend_songs"
  | "open_comfort_tool"
  | "log_cycle"
  | "start_help_mode"
  | "spotify_music"
  | "set_busy";

/**
 * Where each tool runs:
 *  - server:  executed on the server (needs secret keys)
 *  - action:  the phone performs it; the server streams it and assumes success
 *  - ask:     the phone must answer (e.g. location), so the turn pauses for it
 */
export const TOOL_KIND: Record<ToolName, "server" | "action" | "ask"> = {
  call_engineer: "action",
  get_location: "ask",
  send_to_engineer: "server",
  web_search: "server",
  gita_wisdom: "server",
  show_date_plan: "action",
  recommend_songs: "action",
  open_comfort_tool: "action",
  log_cycle: "action",
  start_help_mode: "action",
  spotify_music: "server",
  set_busy: "server",
};

export interface DatePlanStop {
  time: string;
  name: string;
  activity: string;
  area?: string;
  cost_inr: number;
  why?: string;
}

export interface DatePlan {
  title: string;
  location: string;
  vibe: string;
  budget_min_inr: number;
  budget_max_inr: number;
  stops: DatePlanStop[];
  tips?: string[];
}

const STR = { type: "STRING" } as const;
const NUM = { type: "NUMBER" } as const;

/** Gemini function declarations (OpenAPI subset). */
export const FUNCTION_DECLARATIONS = [
  {
    name: "call_engineer",
    description:
      "Start a phone call to Anubhav (The Engineer). Use immediately whenever she wants to call, talk to, or hear him.",
    parameters: { type: "OBJECT", properties: { reason: STR } },
  },
  {
    name: "get_location",
    description:
      "Ask her phone for its current location (she sees a permission prompt). Use before sending a delivery request (chocolates, food, flowers) or when planning something 'near me'. Returns coordinates and an approximate address, or an error if denied.",
    parameters: { type: "OBJECT", properties: { purpose: { ...STR, description: "Short reason shown to her." } } },
  },
  {
    name: "send_to_engineer",
    description:
      "Email Anubhav on her behalf: chocolate or food requests, 'I miss you', hug requests, date requests, SOS, or any message she wants passed on. Only send what she asked to send. For deliveries, include her location if you have it.",
    parameters: {
      type: "OBJECT",
      properties: {
        category: {
          type: "STRING",
          enum: ["chocolate", "food", "flowers", "hug", "miss_you", "date_request", "sos", "message"],
        },
        subject: { ...STR, description: "Short, playful subject line." },
        message: { ...STR, description: "The message for Anubhav, written in Jarvis's voice on her behalf." },
        items: { type: "ARRAY", items: STR, description: "Specific things she wants, if any." },
        urgency: { type: "STRING", enum: ["whenever", "today", "asap"] },
        location: {
          type: "OBJECT",
          properties: { lat: NUM, lng: NUM, address: STR },
          description: "Where to deliver, from get_location or what she said.",
        },
      },
      required: ["category", "subject", "message"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the live web (Tavily). Use for real places, restaurants, cafés, events, opening hours, prices, news, weather, or anything time-sensitive. Prefer specific queries with the city name.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: STR,
        topic: { type: "STRING", enum: ["general", "news"] },
      },
      required: ["query"],
    },
  },
  {
    name: "gita_wisdom",
    description:
      "Fetch a few relevant Bhagavad Gita verses to console her. Use whenever she is overthinking, anxious, low, grieving, afraid, guilty, lonely, hopeless, angry, stressed, or carrying something heavy she can't say to anyone — ESPECIALLY things she can't share or discuss. Returns verses (chapter, verse, transliteration, English meaning); comfort her in your own words and weave in ONE as a living example. Not for emergencies (use start_help_mode) and not for factual lookups (use web_search).",
    parameters: {
      type: "OBJECT",
      properties: {
        feeling: {
          type: "STRING",
          enum: [
            "overthinking",
            "anxiety",
            "sadness",
            "grief",
            "fear",
            "anger",
            "guilt",
            "loneliness",
            "stress",
            "hopelessness",
            "attachment",
            "peace",
            "purpose",
            "general",
          ],
        },
        about: { ...STR, description: "A few words on what's weighing on her, in her own terms, to pick fitting verses." },
      },
      required: ["feeling"],
    },
  },
  {
    name: "recommend_songs",
    description:
      "Show a card of 3-4 uplifting, motivational songs she can play, each opening in Spotify or YouTube. Use when she's feeling down, anxious or overthinking — ideally right after you've consoled her (often alongside gita_wisdom) to lift her mood. Suggest real, well-known songs that fit her moment; the app builds the Spotify/YouTube links from the title and artist, so give accurate titles and artists (no URLs).",
    parameters: {
      type: "OBJECT",
      properties: {
        intro: { ...STR, description: "One warm line introducing the songs, in Jarvis's voice." },
        songs: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              title: STR,
              artist: STR,
              why: { ...STR, description: "One short line on why it'll help her right now." },
            },
            required: ["title", "artist"],
          },
        },
      },
      required: ["songs"],
    },
  },
  {
    name: "show_date_plan",
    description:
      "Display a date plan card on her screen. Call after researching real places with web_search. Costs are realistic estimates for two people in INR.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: STR,
        location: { ...STR, description: "City / area the plan is for." },
        vibe: { ...STR, description: "One line: the feel of the date." },
        budget_min_inr: NUM,
        budget_max_inr: NUM,
        stops: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              time: { ...STR, description: "e.g. 5:30 PM" },
              name: { ...STR, description: "Real place name." },
              activity: STR,
              area: STR,
              cost_inr: { ...NUM, description: "Estimated cost for two." },
              why: { ...STR, description: "Why she'll love it, one line." },
            },
            required: ["time", "name", "activity", "cost_inr"],
          },
        },
        tips: { type: "ARRAY", items: STR },
      },
      required: ["title", "location", "vibe", "budget_min_inr", "budget_max_inr", "stops"],
    },
  },
  {
    name: "open_comfort_tool",
    description:
      "Open one of the app's comfort tools on her screen: chocolate (virtual chocolate box), hotbag (hot water bag + timer), stretch (guided cramp stretches), game (Cramp Crusher mini game).",
    parameters: {
      type: "OBJECT",
      properties: { tool: { type: "STRING", enum: ["chocolate", "hotbag", "stretch", "game"] } },
      required: ["tool"],
    },
  },
  {
    name: "log_cycle",
    description:
      "Update her cycle tracker: period started, period ended, or today's pain (0-10 NPRS) / moods. Pain and moods can be included with any action. Use when she tells you any of these.",
    parameters: {
      type: "OBJECT",
      properties: {
        action: { type: "STRING", enum: ["period_started", "period_ended", "log_pain", "log_moods"] },
        date: { ...STR, description: "YYYY-MM-DD; defaults to today." },
        pain: NUM,
        moods: {
          type: "ARRAY",
          items: { type: "STRING", enum: MOOD_IDS },
        },
      },
      required: ["action"],
    },
  },
  {
    name: "spotify_music",
    description:
      "Use Anubhav's Spotify (connected for her; she doesn't need her own account). Actions: 'his_recent' = songs he's played in the last 24 hours, what he's playing now, and his latest song dedications to her; 'search' = find real songs (needs query; returns track_ids); 'save' = add a song to their shared playlist; 'dedicate' = dedicate a song to Anubhav (adds it to his 'From her' playlist and emails him; optional short note in her words); 'queue' = play a song next on his Spotify, if it's open. Search first to get a track_id. Only save, dedicate or queue when she asks for it.",
    parameters: {
      type: "OBJECT",
      properties: {
        action: { type: "STRING", enum: ["his_recent", "search", "save", "dedicate", "queue"] },
        query: { ...STR, description: "For search: song title and artist." },
        track_id: { ...STR, description: "For save, dedicate, queue: a track_id from search or his_recent." },
        note: { ...STR, description: "For dedicate: optional note from her to him." },
      },
      required: ["action"],
    },
  },
  {
    name: "set_busy",
    description:
      "Set her Jarvis 'busy' status, which Anubhav sees on his page (it's a status for him, not the phone's Do Not Disturb). Use when she says she's busy, in a session or with patients, in a meeting, can't talk, or asks to mark herself busy/free. busy=false when she says she's free or available again. minutes = how long if she says (e.g. 'for 2 hours' = 120, 'till 6' = minutes from now until 6); leave it out for 'until I turn it off'. note = a few words like 'With patients'.",
    parameters: {
      type: "OBJECT",
      properties: {
        busy: { type: "BOOLEAN" },
        minutes: { ...NUM, description: "How long, in minutes. Omit for until she turns it off." },
        note: { ...STR, description: "Optional short reason, in her words." },
      },
      required: ["busy"],
    },
  },
  {
    name: "start_help_mode",
    description:
      "EMERGENCY. Start Help mode on her phone: a loud siren, flashing torch and screen, and her live location emailed to Anubhav. Use IMMEDIATELY, without asking first, whenever she says she feels unsafe, scared of someone, is being followed or harassed, is in danger, or asks for help/SOS. She gets a 5-second countdown to cancel.",
    parameters: {
      type: "OBJECT",
      properties: { reason: { ...STR, description: "A few words on what's happening, passed on to Anubhav." } },
    },
  },
];

/** Tools only some clients can run. */
export function declarationsFor(ctx: JarvisContext) {
  // start_help_mode and recommend_songs render on the app only.
  const appOnly = new Set(["start_help_mode", "recommend_songs"]);
  return FUNCTION_DECLARATIONS.filter((d) => !appOnly.has(d.name) || ctx.helpMode);
}

/* ---------- Stream events (newline-delimited JSON) ---------- */

export type JarvisEvent =
  | { type: "status"; text: string }
  | { type: "tool"; call: ToolCall; label: string }
  | { type: "tool_done"; index: number; ok: boolean; summary: string }
  | { type: "action"; call: ToolCall }
  | { type: "ask"; calls: ToolCall[] }
  | { type: "final"; text: string }
  | { type: "error"; message: string };

/**
 * The server keeps the conversation (in Supabase), so the phone only sends her
 * new message, or the answers to an "ask" to resume the paused turn.
 */
export interface JarvisRequest {
  message?: string;
  context: JarvisContext;
  resume?: { answers: Record<number, Record<string, unknown>> };
}
