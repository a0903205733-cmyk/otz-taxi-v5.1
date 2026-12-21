-- OTZ v5.4：LINE 對話紀錄表（AI 客服學習與每日檢討用）
-- 在 Supabase SQL Editor 執行一次即可；可重複執行，不會重複建表。
-- 程式以 secret key 存取並繞過 RLS；不建立公開 policy，一般使用者無法讀寫。

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  created_at timestamp with time zone not null default now(),
  source_type text not null default 'user',
  source_id text,
  line_user_id text,
  direction text not null check (direction in ('in', 'out')),
  sender_type text not null check (sender_type in ('customer', 'bot', 'ai', 'human', 'system')),
  message_type text not null default 'text',
  content text,
  order_id bigint references public.orders(id) on delete set null,
  meta jsonb not null default '{}'::jsonb
);

create index if not exists messages_source_created_idx
  on public.messages (source_id, created_at desc);

create index if not exists messages_line_user_created_idx
  on public.messages (line_user_id, created_at desc);

create index if not exists messages_order_idx
  on public.messages (order_id)
  where order_id is not null;

alter table public.messages enable row level security;

comment on table public.messages is 'LINE 對話紀錄：客人來訊與官方回覆（bot/ai/human），供 AI 客服學習與每日檢討';
