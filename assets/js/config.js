// ============================================================
// THE COMPOUND — frontend configuration
// ------------------------------------------------------------
// Paste your Supabase project values below.
// Find them in Supabase Dashboard → Project Settings → API.
//
// The anon (public) key is SAFE to ship in frontend code:
// Row Level Security policies in supabase/schema.sql are what
// actually protect the data. NEVER put the service_role key
// here or anywhere in this folder — it bypasses all security.
// ============================================================

window.COMPOUND_CONFIG = {
  SUPABASE_URL: "https://dyhixudhxltjaizyqobu.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR5aGl4dWRoeGx0amFpenlxb2J1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0MzYwMjQsImV4cCI6MjExMzAxMjAyNH0.noXrp2ObbLRRTNrYRpmOTvybvDP8xbvYUoxk3b2th7A",
  // Twelve Data (twelvedata.com) free API key for Market quotes.
  // Free tier is enough for three founders. Leave empty and The
  // Market shows an honest "market data not connected" state —
  // prices are never fabricated. This key is frontend-visible by
  // design of the free tier; it only reads public market data.
  TWELVE_DATA_API_KEY: "5d67961116d54840b7d6bcd1aed1dd49",
};
