# v5.11.2 緊急修復：轉真人靜音名單永久靜音

根因：muted_line_sources 只存 key、靠記憶體 timer 3 分鐘解除；重新部署 timer 消失，客人永久靜音。mode active 也未清此名單。

修復：名單改存 {key, until}，過期自動失效；舊格式（無 until）一律忽略，部署即恢復；mode active 同步清除靜音名單。standby/轉真人靜音保留（3 分鐘到期、每則 standby 刷新）。

驗證：部署後三車隊傳「我想叫車」應回表單。
