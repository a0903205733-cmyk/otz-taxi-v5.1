# OTZ v5.8.2 手動聊天 standby 靜音修復
根因：LINE 手動聊天時 webhook 事件帶 mode:"standby"，程式未讀 event.mode，只靠 chatControl/DB 旗標同步，旗標未同步就插話（人數/行李 FAQ）。
修復：standby 閘門移到所有回覆邏輯最前，靜音+同步旗標+handoff；mode active 清殘留旗標；人數/行李/車型資訊（ride-info）不在機器人表單中時靜默並計入接手跡象，表單中照常處理。
測試：779/779 全過，新增 test/v582-standby-silence.test.js。
