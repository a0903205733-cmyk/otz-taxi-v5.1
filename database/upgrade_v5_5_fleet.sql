-- v5.5.0 三車隊多租戶（OTZ / NTR / SYD）：訂單與訊息來源車隊欄位。
-- 在 Supabase SQL Editor 執行一次即可；程式在未執行前會自動退回相容寫法
-- （fleet 先存 ride_details / messages.meta），執行後自動寫入欄位。
-- 舊資料預設 otz。

alter table public.orders
  add column if not exists fleet text not null default 'otz';

alter table public.messages
  add column if not exists fleet text not null default 'otz';

-- 回填：messages.meta 已有 fleet 的舊紀錄（v5.5 程式先行期間）。
update public.messages
set fleet = meta->>'fleet'
where meta ? 'fleet'
  and meta->>'fleet' in ('otz', 'ntr', 'syd')
  and fleet is distinct from meta->>'fleet';

create index if not exists orders_fleet_created_at_idx
  on public.orders (fleet, created_at desc);

create index if not exists messages_fleet_created_at_idx
  on public.messages (fleet, created_at desc);
