/**
 * The one name of each state the app shows in more than one place, per language. A label takes its
 * words from here, so a chat never has two names for the same state on two pages. "Waiting" is the
 * agent's own waiting (on subagents or a job); what waits on the person is never called that.
 */
const en = {
  /** A chat asks a question, a permission or a command. */
  needsYou: "Needs you",
  /** Its turn ended and nobody opened it since. */
  doneNotOpened: "Done, not opened",
  /** The only thing it asks is to run a command. */
  commandToRun: "Command to run",
};

const ar: typeof en = {
  needsYou: "بانتظارك",
  doneNotOpened: "انتهى ولم يُفتح",
  commandToRun: "أمر للتشغيل",
};

const es: typeof en = {
  needsYou: "Te necesita",
  doneNotOpened: "Terminado, sin abrir",
  commandToRun: "Comando por ejecutar",
};

const fr: typeof en = {
  needsYou: "Vous attend",
  doneNotOpened: "Terminé, non ouvert",
  commandToRun: "Commande à exécuter",
};

const ja: typeof en = {
  needsYou: "あなた待ち",
  doneNotOpened: "完了・未読",
  commandToRun: "実行するコマンド",
};

const ko: typeof en = {
  needsYou: "응답 필요",
  doneNotOpened: "완료, 안 열어봄",
  commandToRun: "실행할 명령",
};

const ptBR: typeof en = {
  needsYou: "Precisa de você",
  doneNotOpened: "Concluído, não aberto",
  commandToRun: "Comando para executar",
};

const ru: typeof en = {
  needsYou: "Ждут вас",
  doneNotOpened: "Готово, не открыто",
  commandToRun: "Команда для запуска",
};

const vi: typeof en = {
  needsYou: "Cần bạn",
  doneNotOpened: "Xong, chưa mở",
  commandToRun: "Lệnh cần chạy",
};

const zhCN: typeof en = {
  needsYou: "等你处理",
  doneNotOpened: "已完成未查看",
  commandToRun: "命令待运行",
};

export const stateNames = { en, ar, es, fr, ja, ko, ptBR, ru, vi, zhCN };
