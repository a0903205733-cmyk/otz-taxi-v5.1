-- v5.7.2 司機歸屬車隊（選用 migration，非上線必要條件）。
-- 程式權威儲存為 settings.driver_fleets_v572 對照表（免 migration
-- 即可上線，既有司機預設 otz）；本檔僅把歸屬鏡像成 drivers.fleet
-- 欄位供 SQL 查詢/未來擴充。執行後程式建立/改車隊會同步寫入欄位，
-- 讀取仍以 settings 對照表優先（見 src/fleets.js driverFleet）。

alter table public.drivers
  add column if not exists fleet text not null default 'otz'
    check (fleet in ('otz', 'syd', 'ntr'));

-- 回填：settings.driver_fleets_v572 已記錄的歸屬。
update public.drivers d
set fleet = s.value ->> d.id::text
from public.settings s
where s.key = 'driver_fleets_v572'
  and s.value ->> d.id::text in ('otz', 'syd', 'ntr')
  and d.fleet is distinct from s.value ->> d.id::text;

create index if not exists drivers_fleet_status_idx
  on public.drivers (fleet, status);

notify pgrst, 'reload schema';
