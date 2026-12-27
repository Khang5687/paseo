/** What the settings pages, their sheets and the first run say when something needs him. */
const en = {
  unsaved: {
    title: "Throw away your changes?",
    message: "What you typed is not saved yet.",
    discard: "Throw away",
    keep: "Keep editing",
    status: "Changes are not saved yet",
  },
  terminalScrollback: "Lines kept for each terminal, from {{min}} to {{max}}",
  shortcutsNeedKeyboard: "Connect a keyboard to see shortcuts.",
  openSpend: "Open Spend",
  spend: {
    notKnown: "No computer has answered yet, so what you spent is not known.",
    hostsAway: "Not connected, so not counted: {{hosts}}",
  },
  connect: {
    brokenLink: "This link is not complete. Copy the whole link again.",
    hostHasSpaces: "A host name has no spaces. Try `omen` or `100.70.1.2`.",
  },
  alerts: {
    blocked: "Blocked by this device",
    blockedInBrowser:
      "Your browser blocks alerts from Paseo, so none will come. Allow them in the browser's settings for this site.",
    blockedOnPhone:
      "Your phone blocks alerts from Paseo, so none will come. Allow them in the phone's settings.",
    openPhoneSettings: "Open phone settings",
    unsupported: "This browser cannot show alerts",
    unsupportedHint: "None will come here. Use the Paseo app on your phone or computer.",
  },
};

const ar: typeof en = {
  unsaved: {
    title: "هل تريد التخلص من تغييراتك؟",
    message: "ما كتبته لم يُحفظ بعد.",
    discard: "تخلص منها",
    keep: "متابعة التعديل",
    status: "لم تُحفظ التغييرات بعد",
  },
  terminalScrollback: "الأسطر المحفوظة لكل طرفية، من {{min}} إلى {{max}}",
  shortcutsNeedKeyboard: "وصّل لوحة مفاتيح لرؤية الاختصارات.",
  openSpend: "فتح صفحة الإنفاق",
  spend: {
    notKnown: "لم يرد أي حاسوب بعد، لذا ما أنفقته غير معروف.",
    hostsAway: "غير متصل، لذا لم يُحتسب: {{hosts}}",
  },
  connect: {
    brokenLink: "هذا الرابط غير مكتمل. انسخ الرابط كله مرة أخرى.",
    hostHasSpaces: "لا يحتوي اسم المضيف على مسافات. جرّب `omen` أو `100.70.1.2`.",
  },
  alerts: {
    blocked: "محظور من هذا الجهاز",
    blockedInBrowser:
      "يحظر متصفحك تنبيهات Paseo، لذا لن يصل أي منها. اسمح بها في إعدادات المتصفح لهذا الموقع.",
    blockedOnPhone: "يحظر هاتفك تنبيهات Paseo، لذا لن يصل أي منها. اسمح بها في إعدادات الهاتف.",
    openPhoneSettings: "فتح إعدادات الهاتف",
    unsupported: "لا يمكن لهذا المتصفح عرض التنبيهات",
    unsupportedHint: "لن يصل أي منها هنا. استخدم تطبيق Paseo على هاتفك أو حاسوبك.",
  },
};

const es: typeof en = {
  unsaved: {
    title: "¿Descartar tus cambios?",
    message: "Lo que escribiste aún no se ha guardado.",
    discard: "Descartar",
    keep: "Seguir editando",
    status: "Los cambios aún no se han guardado",
  },
  terminalScrollback: "Líneas guardadas en cada terminal, de {{min}} a {{max}}",
  shortcutsNeedKeyboard: "Conecta un teclado para ver los atajos.",
  openSpend: "Abrir gasto",
  spend: {
    notKnown: "Ningún ordenador ha respondido aún, así que no se sabe lo que gastaste.",
    hostsAway: "Sin conexión, así que no se cuenta: {{hosts}}",
  },
  connect: {
    brokenLink: "Este enlace no está completo. Copia otra vez el enlace entero.",
    hostHasSpaces: "Un nombre de host no lleva espacios. Prueba `omen` o `100.70.1.2`.",
  },
  alerts: {
    blocked: "Bloqueado por este dispositivo",
    blockedInBrowser:
      "Tu navegador bloquea los avisos de Paseo, así que no llegará ninguno. Permítelos en los ajustes del navegador para este sitio.",
    blockedOnPhone:
      "Tu teléfono bloquea los avisos de Paseo, así que no llegará ninguno. Permítelos en los ajustes del teléfono.",
    openPhoneSettings: "Abrir ajustes del teléfono",
    unsupported: "Este navegador no puede mostrar avisos",
    unsupportedHint: "Aquí no llegará ninguno. Usa la app de Paseo en tu teléfono u ordenador.",
  },
};

const fr: typeof en = {
  unsaved: {
    title: "Abandonner vos modifications ?",
    message: "Ce que vous avez saisi n'est pas encore enregistré.",
    discard: "Abandonner",
    keep: "Continuer la modification",
    status: "Les modifications ne sont pas encore enregistrées",
  },
  terminalScrollback: "Lignes gardées par terminal, de {{min}} à {{max}}",
  shortcutsNeedKeyboard: "Branchez un clavier pour voir les raccourcis.",
  openSpend: "Ouvrir les dépenses",
  spend: {
    notKnown: "Aucun ordinateur n'a encore répondu, donc vos dépenses ne sont pas connues.",
    hostsAway: "Non connecté, donc non compté : {{hosts}}",
  },
  connect: {
    brokenLink: "Ce lien n'est pas complet. Copiez à nouveau le lien entier.",
    hostHasSpaces: "Un nom d'hôte n'a pas d'espaces. Essayez `omen` ou `100.70.1.2`.",
  },
  alerts: {
    blocked: "Bloqué par cet appareil",
    blockedInBrowser:
      "Votre navigateur bloque les alertes de Paseo, donc aucune n'arrivera. Autorisez-les dans les réglages du navigateur pour ce site.",
    blockedOnPhone:
      "Votre téléphone bloque les alertes de Paseo, donc aucune n'arrivera. Autorisez-les dans les réglages du téléphone.",
    openPhoneSettings: "Ouvrir les réglages du téléphone",
    unsupported: "Ce navigateur ne peut pas afficher d'alertes",
    unsupportedHint:
      "Aucune n'arrivera ici. Utilisez l'app Paseo sur votre téléphone ou ordinateur.",
  },
};

const ja: typeof en = {
  unsaved: {
    title: "変更を破棄しますか？",
    message: "入力した内容はまだ保存されていません。",
    discard: "破棄",
    keep: "編集を続ける",
    status: "変更はまだ保存されていません",
  },
  terminalScrollback: "各ターミナルに残す行数（{{min}}〜{{max}}）",
  shortcutsNeedKeyboard: "ショートカットを見るにはキーボードを接続してください。",
  openSpend: "支出を開く",
  spend: {
    notKnown: "まだどのコンピューターからも応答がないため、支出は不明です。",
    hostsAway: "未接続のため含まれていません: {{hosts}}",
  },
  connect: {
    brokenLink: "このリンクは途中で切れています。リンク全体をもう一度コピーしてください。",
    hostHasSpaces: "ホスト名に空白は使えません。`omen` や `100.70.1.2` を試してください。",
  },
  alerts: {
    blocked: "このデバイスでブロックされています",
    blockedInBrowser:
      "ブラウザーが Paseo の通知をブロックしているため、通知は届きません。ブラウザーのこのサイトの設定で許可してください。",
    blockedOnPhone:
      "電話が Paseo の通知をブロックしているため、通知は届きません。電話の設定で許可してください。",
    openPhoneSettings: "電話の設定を開く",
    unsupported: "このブラウザーは通知を表示できません",
    unsupportedHint:
      "ここには通知が届きません。電話またはコンピューターの Paseo アプリを使ってください。",
  },
};

const ko: typeof en = {
  unsaved: {
    title: "변경 사항을 버릴까요?",
    message: "입력한 내용이 아직 저장되지 않았습니다.",
    discard: "버리기",
    keep: "계속 편집",
    status: "변경 사항이 아직 저장되지 않았습니다",
  },
  terminalScrollback: "터미널마다 보관하는 줄 수({{min}}~{{max}})",
  shortcutsNeedKeyboard: "단축키를 보려면 키보드를 연결하세요.",
  openSpend: "지출 열기",
  spend: {
    notKnown: "아직 응답한 컴퓨터가 없어 지출을 알 수 없습니다.",
    hostsAway: "연결되지 않아 계산에서 빠짐: {{hosts}}",
  },
  connect: {
    brokenLink: "링크가 완전하지 않습니다. 링크 전체를 다시 복사하세요.",
    hostHasSpaces: "호스트 이름에는 공백이 없습니다. `omen` 또는 `100.70.1.2`를 입력해 보세요.",
  },
  alerts: {
    blocked: "이 기기에서 차단됨",
    blockedInBrowser:
      "브라우저가 Paseo 알림을 차단해 알림이 오지 않습니다. 브라우저의 이 사이트 설정에서 허용하세요.",
    blockedOnPhone:
      "휴대폰이 Paseo 알림을 차단해 알림이 오지 않습니다. 휴대폰 설정에서 허용하세요.",
    openPhoneSettings: "휴대폰 설정 열기",
    unsupported: "이 브라우저는 알림을 표시할 수 없습니다",
    unsupportedHint: "여기에는 알림이 오지 않습니다. 휴대폰이나 컴퓨터의 Paseo 앱을 사용하세요.",
  },
};

const ptBR: typeof en = {
  unsaved: {
    title: "Descartar suas alterações?",
    message: "O que você digitou ainda não foi salvo.",
    discard: "Descartar",
    keep: "Continuar editando",
    status: "As alterações ainda não foram salvas",
  },
  terminalScrollback: "Linhas guardadas em cada terminal, de {{min}} a {{max}}",
  shortcutsNeedKeyboard: "Conecte um teclado para ver os atalhos.",
  openSpend: "Abrir gastos",
  spend: {
    notKnown: "Nenhum computador respondeu ainda, então não se sabe quanto você gastou.",
    hostsAway: "Sem conexão, então não contado: {{hosts}}",
  },
  connect: {
    brokenLink: "Este link não está completo. Copie o link inteiro de novo.",
    hostHasSpaces: "Um nome de host não tem espaços. Tente `omen` ou `100.70.1.2`.",
  },
  alerts: {
    blocked: "Bloqueado por este dispositivo",
    blockedInBrowser:
      "Seu navegador bloqueia os avisos do Paseo, então nenhum chegará. Permita-os nas configurações do navegador para este site.",
    blockedOnPhone:
      "Seu celular bloqueia os avisos do Paseo, então nenhum chegará. Permita-os nas configurações do celular.",
    openPhoneSettings: "Abrir configurações do celular",
    unsupported: "Este navegador não consegue mostrar avisos",
    unsupportedHint: "Nenhum chegará aqui. Use o app Paseo no celular ou no computador.",
  },
};

const ru: typeof en = {
  unsaved: {
    title: "Отменить ваши изменения?",
    message: "Введённый текст ещё не сохранён.",
    discard: "Отменить изменения",
    keep: "Продолжить правку",
    status: "Изменения ещё не сохранены",
  },
  terminalScrollback: "Сколько строк хранит каждый терминал, от {{min}} до {{max}}",
  shortcutsNeedKeyboard: "Подключите клавиатуру, чтобы увидеть сочетания клавиш.",
  openSpend: "Открыть расходы",
  spend: {
    notKnown: "Ни один компьютер ещё не ответил, поэтому расходы неизвестны.",
    hostsAway: "Нет связи, поэтому не учтено: {{hosts}}",
  },
  connect: {
    brokenLink: "Ссылка неполная. Скопируйте всю ссылку ещё раз.",
    hostHasSpaces: "В имени хоста нет пробелов. Попробуйте `omen` или `100.70.1.2`.",
  },
  alerts: {
    blocked: "Заблокировано этим устройством",
    blockedInBrowser:
      "Браузер блокирует уведомления Paseo, поэтому они не придут. Разрешите их в настройках браузера для этого сайта.",
    blockedOnPhone:
      "Телефон блокирует уведомления Paseo, поэтому они не придут. Разрешите их в настройках телефона.",
    openPhoneSettings: "Открыть настройки телефона",
    unsupported: "Этот браузер не умеет показывать уведомления",
    unsupportedHint:
      "Здесь они не придут. Используйте приложение Paseo на телефоне или компьютере.",
  },
};

const vi: typeof en = {
  unsaved: {
    title: "Bỏ những thay đổi của bạn?",
    message: "Những gì bạn gõ chưa được lưu.",
    discard: "Bỏ",
    keep: "Sửa tiếp",
    status: "Thay đổi chưa được lưu",
  },
  terminalScrollback: "Số dòng giữ lại cho mỗi terminal, từ {{min}} đến {{max}}",
  shortcutsNeedKeyboard: "Kết nối bàn phím để xem phím tắt.",
  openSpend: "Mở trang chi tiêu",
  spend: {
    notKnown: "Chưa máy tính nào trả lời, nên chưa biết bạn đã chi bao nhiêu.",
    hostsAway: "Chưa kết nối nên chưa tính: {{hosts}}",
  },
  connect: {
    brokenLink: "Link này chưa đủ. Hãy sao chép lại toàn bộ link.",
    hostHasSpaces: "Tên máy không có dấu cách. Thử `omen` hoặc `100.70.1.2`.",
  },
  alerts: {
    blocked: "Bị thiết bị này chặn",
    blockedInBrowser:
      "Trình duyệt đang chặn thông báo của Paseo nên sẽ không có thông báo nào. Hãy cho phép trong cài đặt của trình duyệt cho trang này.",
    blockedOnPhone:
      "Điện thoại đang chặn thông báo của Paseo nên sẽ không có thông báo nào. Hãy cho phép trong cài đặt của điện thoại.",
    openPhoneSettings: "Mở cài đặt điện thoại",
    unsupported: "Trình duyệt này không hiện được thông báo",
    unsupportedHint:
      "Sẽ không có thông báo nào ở đây. Hãy dùng ứng dụng Paseo trên điện thoại hoặc máy tính.",
  },
};

const zhCN: typeof en = {
  unsaved: {
    title: "放弃你的更改？",
    message: "你输入的内容还没有保存。",
    discard: "放弃",
    keep: "继续编辑",
    status: "更改尚未保存",
  },
  terminalScrollback: "每个终端保留的行数，从 {{min}} 到 {{max}}",
  shortcutsNeedKeyboard: "连接键盘后可查看快捷键。",
  openSpend: "打开支出",
  spend: {
    notKnown: "还没有电脑响应，所以不知道花了多少。",
    hostsAway: "未连接，因此未计入：{{hosts}}",
  },
  connect: {
    brokenLink: "这个链接不完整。请重新复制整个链接。",
    hostHasSpaces: "主机名不能有空格。试试 `omen` 或 `100.70.1.2`。",
  },
  alerts: {
    blocked: "被此设备阻止",
    blockedInBrowser:
      "浏览器阻止了 Paseo 的提醒，所以不会收到任何提醒。请在浏览器的此网站设置中允许。",
    blockedOnPhone: "手机阻止了 Paseo 的提醒，所以不会收到任何提醒。请在手机设置中允许。",
    openPhoneSettings: "打开手机设置",
    unsupported: "此浏览器无法显示提醒",
    unsupportedHint: "这里不会收到提醒。请使用手机或电脑上的 Paseo 应用。",
  },
};

export const settingsHelp = { en, ar, es, fr, ja, ko, ptBR, ru, vi, zhCN };
