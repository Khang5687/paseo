---
title: 语音
description: 配置本地优先的 ONNX 或 OpenAI 语音模型，用于 Paseo 中的听写和免手动语音模式。
nav: 语音
---

# 语音 {#voice}

Paseo 内置语音支持，既可以在 Composer 中口述输入提示词，也可以通过免手动语音模式与编程环境对话。

语音功能采用本地优先设计。你可以完全在本地使用 ONNX 模型完成语音识别与合成，也可以按使用位置单独配置 OpenAI（或任意 OpenAI 兼容端点），或为朗读和收听选择 ElevenLabs 或 Mistral Voxtral。语音模式的推理与编排会直接复用主机上已安装并完成认证的任意 Agent Provider。

## 工作原理 {#how-voice-works}

- **语音输入与输出**：听写语音转文字（`features.dictation.stt`）、语音模式聆听（`features.voiceMode.stt`）以及语音模式朗读（`features.voiceMode.tts`）各自独立选择 `local`、`openai`、`elevenlabs` 或 `mistral`。轮次检测始终在本地。
- **本地语音运行时**：默认在 CPU 上运行的 ONNX 模型。
- **语音模式对话**：聊天自己的 Agent，以语音提示词重新加载。它通过调用 [`speak`](/docs/reference/mcp#speak) 工具出声回答。
- **工具路径**：`speak` 属于 [Paseo 工具](/docs/reference/mcp)。有原生工具接口的 Provider（OMP）直接获得它；其他 Provider 通过 Paseo MCP 服务器获得它。

语音模式需要打开 **启用 Paseo tools**（**设置 → 主机 → Tools & prompts**，或 `daemon.mcp.injectIntoAgents: true`）。工具注入默认关闭。关闭时，Agent 没有 `speak` 工具，所以 Paseo 会拒绝启动语音模式并说明原因。设置了 `paseoTools.enabled: false` 的 Provider 也会同样被拒绝。

听写默认开启。语音模式默认关闭，需要在 **设置 → 主机 → 语音** 中开启，或将 `features.voiceMode.enabled` 设为 `true`。

## Agent 工作时说话 {#talking-while-the-agent-works}

Agent 运行期间也可以开启语音模式，并随时说话。麦克风设为 **唤醒词** 时，Agent 工作期间要先唤醒它（见 [麦克风何时收听](#when-the-mic-listens)）。

- Agent 朗读时，只有停止词能打断它的声音："Jarvis"、"hey Jarvis"、"wait"、"stop"、"hold on"，或越南语 "khoan"、"dừng lại"、"chờ đã"、"thôi"。停止词要放在最前面："wait, run the tests" 会停止朗读并发送 "run the tests"；只说 "stop" 只会停止朗读。其他说话声，以及扬声器传回的 Agent 自己的声音，都不会打断朗读，也不会被发送。轻点语音面板，或在黑屏上双击退出黑屏，也会停止朗读。无论哪种方式，Agent 都会继续工作。
- 你说完后，消息会加入 Agent 正在进行的轮次，与使用 **引导（Steer）** 发送方式输入的文字消息相同。如果 Agent 空闲，则开始新一轮。
- 要停止 Agent，请按 **停止**（红色方块）。语音开启且 Agent 运行时，它位于语音面板的末端。说话不会停止 Agent，结束语音也不会：挂断按钮和语音快捷键只关闭语音。
- 语音模式通过重新加载会话，为 Agent 配置语音提示和 `speak` 工具，而重新加载会结束正在运行的轮次。如果你在 Agent 运行期间开启语音模式，Paseo 会等这一轮结束后再应用它们。在此之前，你的消息会在没有 `speak` 工具的情况下送达 Agent，所以它用普通聊天消息回答，而不是朗读。运行期间关闭语音模式，同样会等这一轮结束。

## 发送消息 {#sending-a-message}

在 **设置 → 主机 → 语音 → 发送** 中选择语音消息的发送方式：

- **自动**（默认）：你停下说话约一秒后，消息就会发送。
- **说 “over”**：Paseo 会跨过停顿持续收听，直到你以 “over” 结尾。这个词本身不会发送。它只在作为最后一个词时生效，所以 “go over the plan” 或 “overall” 都不会触发发送。

消息准备好时会响一声轻柔的短提示音。可在 **设置 > 语音 > 发送提示音** 中关闭它，或把 `features.voiceMode.sendBeep` 设为 `false`。等待时间保持不变，所以 “cancel” 的用法相同，只是没有声音。主机升级到支持该功能的版本后，才会显示这一行。提示音之后约两秒内，说 “cancel”（或 “cancel that”）即可丢弃这条消息，Paseo 会回答 “Cancelled.”。如果你接着说别的内容，这条消息会立刻发送。只有整句都是这个词时才算取消：“cancel the build” 会作为消息发送。没有待发送的消息时，说 “cancel” 会听到 “Nothing to cancel.”。

无论你说什么语言，“over” 和 “cancel” 都是英文单词。关闭语音模式时，已经在等待发送的消息会发送。还在等待 “over” 的内容不会发送，也不会丢失：它会放进该对话的输入框，由你发送、修改或删除。说 “stop listening” 则会丢弃它。内容在等待 “over” 时，语音栏显示 “说“over”即可发送”，安静 8 秒后 Paseo 会说一次 “Say over to send.”。语音识别常把 “over” 听错；结尾的 “ober”、“oba” 和 “ova” 也算作 “over”。主机升级到支持该功能的版本后，才会显示 **发送** 这一行。

## 等待提示音 {#the-waiting-sound}

在语音模式下等待 Agent 时，应用可以播放一段轻柔的两拍提示音，像心跳一样，每隔几秒重复一次。它默认**关闭**。在 **设置 > 语音 > 等待提示音** 中开启，或把 `features.voiceMode.thinkingSound` 设为 `true`。修改立即生效，等待过程中也一样。主机升级到支持该功能的版本后，才会显示这一行；不支持的主机会继续播放这段提示音。

## 智能结束说话 {#smart-end-of-talk}

在 **设置 > 语音 > 智能结束说话** 中开启，或把 `features.voiceMode.smartEnd` 设为 `true`（默认关闭）。它只在 **自动** 模式下生效；“说 over” 模式保持原样。Paseo 不再固定等一秒，而是听你是否说完：一句话说完后短暂停顿，约 0.7 秒就会发送；如果你听起来还在思考，它会继续听，最长 2.5 秒。如果模型无法加载，Paseo 只记录一次日志，并改用固定的一秒。修改从你的下一句开始生效，语音开启时也一样。

如果最后一个词表明你还没说完，Paseo 也会保留这条消息。下面这些词作为最后一个词、且后面没有句号时，它总共会等约五秒，并把你接着说的内容合并进同一条消息：

- 英文：and, but, so, or, the, a, to, with, because, number，以及最后出现的阿拉伯数字（例如 “42”）。
- 越南语：và, rồi, là, mà, thì, nhưng, với, của, cho, số。

下面这些说法即使带句号也会保留：wait, hold on, hang on, let me think；khoan (đã), chờ / đợi chút / đã / tí, để anh / em / tôi / mình nghĩ (đã / chút / tí)。“I can't wait.” 不会保留。这些列表是固定的。“rồi”、“mà” 这样的词也可能结束一句完整的话（“Được rồi.”），所以带句号时连接词不会触发保留。如果列表里的某个词妨碍了你，或者缺少某个词，请告诉我们，我们会修改列表。结尾说 “over” 仍会立刻发送，提示音后的两秒内 “cancel” 仍然有效。判断停顿的音频模型对越南语最弱，请先试用，再决定是否长期开启。主机升级到支持该功能的版本后，才会显示这一行。

## 用语音关闭语音 {#turning-voice-off-by-voice}

单独说一句 “stop listening”，语音就会完全关闭，效果和挂断按钮一样。Paseo 会说 “Voice off.”，关闭麦克风，Agent 继续工作。语音保持关闭，直到你再次打开。

- 英文：“stop listening”、“stop listening to me”、“voice off”。
- 越南语：“tắt nghe”、“đừng nghe nữa”、“tắt giọng nói”。

任何状态下都有效：消息正在等待那两秒时（这条消息会被丢弃，不会发送）、Paseo 等你说 “yes” 时，以及 Agent 正在朗读时。只有整句都是这个词时才算：“I told it to stop listening for events” 会作为消息发送。需要 App 和主机都支持该功能。

## 麦克风何时收听 {#when-the-mic-listens}

在 **设置 → 主机 → 语音 → 麦克风** 中选择麦克风何时收听：

- **始终开启**（默认）：语音开启期间，麦克风会听到你说的每句话。
- **唤醒词**：消息发出后麦克风休眠，所以路上的噪音和身边的人声不会变成消息。Agent 开口说话或向你提问时，它会打开，并在 Agent 说完后再开几秒（**回复后收听**：关闭、5、8 或 15 秒，默认 8 秒）。在这段时间内开始说的话会被完整听完。之后，轻点语音面板（或在黑屏上双击）即可唤醒它；一声轻柔的双音提示表示它又在收听了。

Agent 工作时面板显示 “休眠中”，轮到你说话时显示倒计时。休眠的麦克风什么都听不到，语音命令也一样，所以说 “stop listening” 或 “go to” 之前要先唤醒它。对应的配置是 `features.voiceMode.listenMode`（`"always"` 或 `"wake"`）和 `features.voiceMode.replyWindowSeconds`。主机升级到支持该功能的版本后，才会显示这两行。

## Hey Jarvis {#hey-jarvis}

说 **“Hey Jarvis”** 即可唤醒休眠的麦克风，不用点屏幕。把它和消息一口气说完（“Hey Jarvis, list chats”），消息会照常发出，唤醒词本身不会被发送。在 Agent 说话时说出它，Agent 会立刻停下。

唤醒词在你的手机或浏览器上收听，而不是在主机上，所以休眠的麦克风依然什么都不发送。它支持 Android、网页和桌面端，iOS 暂不支持。在 **设置 → 主机 → 语音 → 唤醒词：“Hey Jarvis”** 中关闭它，或把 `features.voiceMode.wakeWord` 设为 `false`。`features.voiceMode.wakeWordThreshold`（默认 0.3，范围 0.05 到 0.95）决定它要多确定才唤醒：越低越容易唤醒，误唤醒也越多。发音相近的名字，比如 “Hey Charles” 或 “Hey Travis”，也可能唤醒它。

唤醒词模型是 openWakeWord 的 “hey jarvis”，采用 CC BY-NC-SA 4.0 许可（非商业用途）。

## 在对话之间切换 {#moving-between-chats}

把命令单独说成一整句，语音就会切换到另一个对话，不用点屏幕：

- **“Go to fitup”**：打开该项目的对话，并在那里继续语音。项目里有多个对话时，Paseo 会按从新到旧读出最多五个对话名，然后问 “Which one?”。用名字（“food scan”）或序号（“the second one”）回答。说的内容对不上任何对话时，会听到 “No chat called that.”，这句话也不会发给任何 Agent。
- **“Go to fitup food scan”**：一次说出项目和对话。在当前项目里，只说对话名也可以（“go to food scan”）。
- **“List chats”** 或 **“Which chats”**：读出当前项目的对话，然后同样等你选择。
- **“Go back”**：回到语音之前所在的对话，不管它在哪台主机上。

语音在新对话中开启后，Paseo 会说出你在哪里（“fitup, food scan.”）。这些命令没有提示音，也不需要说 “over”。名字是模糊匹配的：“fit up” 能找到 FitUp，长标题只说其中一段也可以。以 “go to” 开头但没有说出项目或对话的句子（“go to the auth module and add logging”）会照常发给 Agent。对话指未归档的顶层 Agent，子 Agent 不会列出。这些命令是英文单词，并且需要支持该功能的 App 和主机。

“Go to” 会在 App 连接的所有主机上查找。对话在另一台主机上时，Paseo 到达时会说出主机名（“fitup on Mac, gym log.”）。两台主机上有同名项目时，Paseo 会问 “fitup on Omen or on Mac?”，用主机名或 “the second one” 回答。唯一匹配的项目在离线或休眠的主机上时，Paseo 会说明（“groceries is on Mac, which is offline.”），语音留在原处。主机名就是这些主机在 App 里的名字。“List chats” 读出的是你当前主机上当前项目的对话。

## 附加照片和视频 {#attaching-photos-and-videos}

单独说一句 **“attach a photo”**，Paseo 会在开着语音的对话上打开相册选择器。它会说 “Opening photos.”，选择器打开期间不再收听。选好一张或多张照片或视频后，Paseo 会说 “Attached 2. Say your message.”，你说的下一条消息会带着它们发给 Agent。不选就关闭选择器，Paseo 会说 “No photos attached.”。

- 其他说法也可以：“send a picture”、“add a video”、“attach photos”、“gửi ảnh”、“đính kèm ảnh”、“gửi video”。只有整句都是命令时才算：“send a picture of the bug to Bob” 会作为普通消息发给 Agent。
- Agent 会把照片当作图片看到。视频和附件按钮发送的文件一样，作为主机上的文件送达：Agent 拿到文件路径，可以用自己的工具打开。大多数 Agent 无法直接观看视频。
- 每个文件最大 50 MB。更大的视频会被略过，Paseo 会读出来，并在屏幕上提示。
- 在手机上，系统选择器会直接打开。在桌面 App 中会打开只显示图片和视频的文件对话框。在浏览器中，需要点一下出现的提示里的 **Choose**，因为浏览器只有在点击之后才允许打开文件对话框。
- 关闭语音或切换到其他对话时，已选但还没发送的照片会被丢弃。

## 向 Paseo 提问 {#asking-paseo}

以 “Paseo,” 开头并稍作停顿，Paseo 会直接朗读回答，而不是把这句话发给 Agent：

- “Paseo, which chats are waiting on me?”
- “Paseo, what's going on in fitup?”
- “Paseo, what did the agent just say?”

回答来自一个单独的小模型。它读取这台主机上的对话：名字和状态、等你处理的事项（审批、问题框、未回答的问题），以及当前对话和你点名的对话里的最近消息。回答只有几句短话。稍慢时 Paseo 会先说 “One sec.”；20 秒内没有回答时会说 “Sorry, no answer.”。

Paseo 还能替你做四件事：

- “Paseo, tell the food scan chat to add a loading spinner.”：把这条消息发到该对话。正在运行时会并入当前运行，不会打断它。
- “Paseo, approve the plan in release beta.”：回答该对话正在等待的审批或问题框。问题框要说出选项（“go with Redis”）。包含多个问题的问题框请在 App 中回答。
- “Paseo, start a new chat in notes and ask it to sum up today's work.”：在该项目中新建对话，沿用该项目最新对话的提供方、模型和模式，并发送这条消息。
- “Paseo, stop the long build chat.”：停止该对话的运行。

Paseo 会先复述要做的事（“Send to fitup, food scan redesign: add a loading spinner. Okay?”），只有你说同意时才执行：“yes”、“yeah, go ahead”、“sure”、“do it”、“send it”。说 “no”、“wait” 或 “cancel” 会放弃。其他回答会听到一次 “Should I send it? Say yes or no.”；第二次仍听不清，或安静约 8 秒，也会放弃。放弃时会听到 “Okay, not doing it.”，等待确认期间说的话不会发到任何对话。点名的项目有多个对话时，Paseo 会先问是哪一个。模型只提出建议；由 Paseo 确认对话存在并亲自执行。这些操作只作用于同一台主机上的对话。

停顿很重要：“Paseo app crashes on start” 没有停顿，会照常发给 Agent；句子中间出现 “Paseo” 也一样。只说 “Paseo.” 时，Paseo 会回答 “Yes?”，你的下一句就是问题。名字后面跟切换命令时仍然会切换（“Paseo, go to fitup”）。

在 **设置 > 语音 > 回答 “Paseo, …”** 中选择模型，或把 `features.voiceMode.sideHelperModel` 设为 `<provider>/<model>`。默认是 `omp/anthropic/claude-haiku-5-5`。每个问题会调用一次模型，附带最多约 6,000 个 token 的对话数据，会计入该提供方的用量。主机升级到支持该功能的版本后，才会显示这一行。

### 顺便问一个对话 {#asking-a-chat-by-the-way}

“Paseo, ask food scan why is the scan slow?” 会向那个对话提一个旁支问题，而不打断它。对话的只读副本来回答，Paseo 把答案读出来。问题和答案也会出现在该对话的 **By the way** 面板里。像 “go to” 那样说出对话名（“fitup”、“fitup food scan” 或 “this chat”）；如果问题开头的词可能被当成名字的一部分，在名字后停顿一下（逗号）会更准。

- 回答后 2 分钟内，以 “and…” 或 “what about…” 开头（“and the cache?”）就会继续问同一个副本。前面加 “Paseo,” 也可以。
- 说 “new question” 会在同一个对话里开一个新话题：“new question, who wrote the cache?”，或者先只说 “new question”，再说问题。
- 第一个回答要读完整个对话，可能需要一些时间。Paseo 会先说 “One sec.”；2 分钟后不再等待，并告诉你答案会出现在 By the way 里。
- 长答案只读前几句，其余内容在面板里。
- 超过 2 分钟后，“and…” 又会作为普通的话发给 Agent。

## 朗读速度 {#speaking-speed}

Paseo 默认以 1.2 倍速朗读回答。在 **设置 > 语音 > 朗读速度** 中选择 **正常**、**1.2x** 或 **1.4x**，也可以设置 `features.voiceMode.speechSpeed`（0.5 到 2 之间的数字，1 为正常速度）。修改从下一句开始生效，语音开启时也一样。同一个值适用于所有语音 Provider：本地语音和 OpenAI 都会使用它，所以更换语音 Provider 后设置仍然有效。在这个设置出现之前配置的本地 `features.voiceMode.tts.speed` 或 `PASEO_VOICE_LOCAL_TTS_SPEED`，在你选择速度之前仍然有效。主机运行支持该功能的版本后，才会出现这一行。

使用 ElevenLabs 时，速度同样从下一句开始生效；0.7x 到 1.2x 的限制见 [ElevenLabs 语音选项](#elevenlabs-voice-option)。

## 听写跟随语音模式 {#dictation-follows-voice-mode}

除非你为听写单独设置，消息框里的听写使用与语音模式聆听相同的语音转文字。在 **设置 > 语音 > 听写 > 语音转文字** 中，它对应第一个选项，也是默认值：**与语音模式相同**。它沿用语音模式聆听的全部设置：Provider、模型、语言；使用 ElevenLabs Scribe 或 Mistral Voxtral 时，还包括词表和背后的本地模型。修改聆听设置，听写也随之改变，语音模式关闭时同样如此。只有麦克风的录音方式保持独立。

在配置中，这对应不设置 `features.dictation.stt`，或设为 `{ "provider": "voice" }`（`PASEO_DICTATION_STT_PROVIDER=voice`）。在那里填写任何其他 Provider，听写就会像以前一样使用自己的语音转文字。听写跟随语音模式时，仅用于听写的环境变量 `PASEO_DICTATION_LOCAL_STT_MODEL` 和 `PASEO_DICTATION_LANGUAGE` 让位于语音模式的对应变量。

## 词语文件 {#word-files}

语音转文字常把名字听错。把你的名字写进纯文本文件，Paseo 会让语音转文字预期这些词，并告诉 **整理我的话** 怎么拼写。语音模式和听写都适用，需使用 ElevenLabs Scribe 或 Mistral Voxtral。本地语音不接受词表，因此那时只有整理步骤使用这些文件。

每行一个条目，最重要的放在前面：

```text
# 正确的词: 常被写成的样子
Pepetools: peppy, pepe
Maddisons
# 永远不发送也不建议这个词
!Jarvis
```

- **项目词语** 放在 git 仓库根目录的 `.agents/voice-terms.txt`。在该仓库中工作的对话会使用它。
- **所有对话通用的词语** 放在一个共享文件里，在 `config.json` 中指定：

```json
{
  "features": {
    "voiceMode": {
      "terms": { "sharedFile": "/home/me/voice-terms.txt" }
    }
  }
}
```

`terms.projectFile` 修改项目文件在仓库内的路径。修改词语文件无需重启即可生效。项目词语在前，然后是共享词语，最后是内置列表和 `keyterms`；列表超出 Provider 上限时，末尾部分会被丢弃。

"常被写成的样子" 由 **整理我的话** 使用：只有当句子明显指你的词时才替换。

## 对听写文字的修改 {#edits-of-dictated-text}

当你在消息框里听写、修改文字再发送时，主机会记下你改了什么，以便用你自己的更正来改进语音转文字：它写出的词、你改成发送的词，以及前后最多各六个词。它不会保存整条消息，也不保存你只在听写内容之前或之后键入的文字，或连续超过五个词、且只有添加或只有删除的部分。对于大部分被你重写的消息，只记录词数。它不会自行向词语文件添加任何内容。

这些记录只留在主机上的 `~/.local/state/paseo/voice-edits/`，每天一个文件，保留 14 天，不会发送到任何地方。关闭 **设置 > 语音 > 保留每轮录音** 也会停止记录。

## 本地语音 {#local-speech}

本地语音默认使用 `parakeet-tdt-0.6b-v2-int8` 作为语音转文字模型，使用 `kokoro-en-v0_19`（`speakerId: 0`）作为文字转语音模型。

已启用功能所缺失的模型会在 daemon 启动时自动下载到 `$PASEO_HOME/models/local-speech`，并且只会下载缺失的文件。打开 **设置 → 主机 → 语音** 可查看每个本地模型的大小和语言范围，也可以手动下载或删除模型。

### 本地 STT 模型与语言支持 {#local-stt-models-and-language-support}

| 模型 ID                     | 支持语言                    |
| --------------------------- | --------------------------- |
| `parakeet-tdt-0.6b-v2-int8` | 仅英语（默认）              |
| `parakeet-tdt-0.6b-v3-int8` | 25 种欧洲语言，自动检测语种 |
| `whisper-base`              | 99 种语言                   |

`language` 字段会同时传递给两种 Provider 的语音转文字会话。本地识别模型目前会自动检测说话语言，设置 `language` 不会扩展模型本身支持的语言范围。听写时留空 `features.dictation.stt.language` 即可自动检测；若省略 `features.voiceMode.stt.language`，Paseo 会优先沿用听写语言，再退回到 `en`。

`config.json` 中的默认本地配置示例：

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" }
    },
    "voiceMode": {
      "llm": { "provider": "claude", "model": "haiku" },
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" },
      "tts": { "provider": "local", "model": "kokoro-en-v0_19", "speakerId": 0 }
    }
  },
  "providers": {
    "local": {
      "modelsDir": "~/.paseo/models/local-speech"
    }
  }
}
```

如需多语言本地听写，请选择多语言模型，例如 `parakeet-tdt-0.6b-v3-int8` 或 `whisper-base`：

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v3-int8" }
    }
  }
}
```

## OpenAI 语音 {#openai-speech}

将 `provider` 设为 `openai`，并在每个需要使用的位置内联配置凭据。听写、语音模式聆听和语音模式朗读各自拥有独立的 `apiKey`、`baseUrl` 和 `model`：

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "model": "gpt-transcribe"
      }
    },
    "voiceMode": {
      "enabled": true,
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-transcribe",
        "language": "en"
      },
      "tts": {
        "provider": "openai",
        "baseUrl": "https://your-server/v1",
        "model": "tts-1",
        "voice": "alloy"
      }
    }
  }
}
```

| Provider | 语音转文字字段                                                  | 文字转语音字段                              |
| -------- | --------------------------------------------------------------- | ------------------------------------------- |
| `local`  | `model`、`language`                                             | `model`、`speakerId`、`speed`、`numThreads` |
| `openai` | `apiKey`、`baseUrl`、`model`、`language`、`confidenceThreshold` | `apiKey`、`baseUrl`、`model`、`voice`       |

除 `provider` 外的字段均可选；省略 `model` 时使用 Provider 的默认模型。OpenAI 的 `model` 和 `voice` 字段接受 OpenAI 兼容服务器的自定义 ID。保存在主机上的 API 密钥在应用中为只写状态。

本地 TTS 的 `numThreads`（1 到 32）设置朗读时使用的 CPU 线程数。未设置时，Paseo 使用 CPU 核心数的一半，最少 2、最多 6。线程越多，开口越快：在 12 核主机上，用 6 个线程代替 2 个，首个声音的等待时间从约 3.4 秒降到约 2 秒。

OpenAI 已于 2027 年 1 月 6 日停用托管的文字转语音服务（`api.openai.com` 上的 `/v1/audio/speech`）。当 `features.voiceMode.tts` 使用 `provider: "openai"` 时，Paseo 要求配置自定义的非 OpenAI `baseUrl`（直接写在站点配置中，或通过 `OPENAI_TTS_BASE_URL` / `OPENAI_BASE_URL` 设置）。未配置自定义 `baseUrl` 的旧 `config.json` 仍可正常加载，但 Paseo 会将文字转语音标记为不可用，直到你切换为 `local` 或设置 OpenAI 兼容服务器 URL。

已保存的内联 `apiKey` 或 `baseUrl` 优先于环境变量。当已保存的 `baseUrl` 指向自定义 OpenAI 兼容服务器（除 `api.openai.com` 外的任何主机）时，Paseo 仅使用该站点保存的 `apiKey`（不会回退到 `OPENAI_STT_API_KEY`、`OPENAI_TTS_API_KEY` 或 `OPENAI_API_KEY`），不发送 `OpenAI-Organization` 和 `OpenAI-Project`，并且允许不配置 API 密钥。若未保存内联 `baseUrl`，语音转文字会检查 `OPENAI_STT_BASE_URL`，文字转语音会检查 `OPENAI_TTS_BASE_URL`，两者最终都会回退到 `OPENAI_BASE_URL`；通过环境变量指定的自定义 URL 可以使用环境变量密钥，也可以无密钥运行。对于 `api.openai.com` 的语音转文字，Paseo 会读取 `OPENAI_STT_API_KEY`，最终回退到 `OPENAI_API_KEY`。

在 `api.openai.com` 上，语音转文字默认使用 `gpt-transcribe`，并会在运行时将即将下线的模型 ID（`whisper-1`、`gpt-4o-transcribe`、`gpt-4o-mini-transcribe` 及带日期的快照）升级为 `gpt-transcribe`，不会修改 `config.json`。在自定义 `baseUrl` 服务器上，Paseo 会原样保留所配置的 `model`（省略时默认为 `whisper-1`）。这些凭据仅用于 Paseo 语音流量。

旧版 `providers.openai` 配置会自动加载到缺少内联值的 OpenAI 使用位置，并在下次保存时迁移为内联结构。如果没有可接收该密钥的 OpenAI 使用位置，旧密钥会被丢弃并记录警告。

在配置的 OpenAI `baseUrl` 下，Paseo 会调用以下路径：

- 听写 STT：`/v1/audio/transcriptions`
- 语音模式 STT：`/v1/audio/transcriptions`
- 语音模式 TTS（需要自定义 OpenAI 兼容 `baseUrl`）：`/v1/audio/speech`

## ElevenLabs 语音选项 {#elevenlabs-voice-option}

ElevenLabs 可以用快速的云端声音（Flash v2.5）朗读回答，可以直连，也可以经 OpenRouter。如果也想让 ElevenLabs 负责收听，见 [ElevenLabs Scribe 选项](#elevenlabs-scribe-option)。

在 **设置 > 语音 > 朗读** 中选择 **ElevenLabs**，也可以把 `features.voiceMode.tts.provider` 设为 `"elevenlabs"`（或设置 `PASEO_VOICE_TTS_PROVIDER=elevenlabs`）。主机运行支持该功能的版本后，才会出现这个选项。

```json
{
  "features": {
    "voiceMode": {
      "tts": { "provider": "elevenlabs", "voice": "EXAVITQu4vr4xnSDxMaL" }
    }
  }
}
```

- **密钥放在主机的环境变量里，由它决定走哪条路线。** Paseo 读取 `ELEVENLABS_API_KEY`（直连 ElevenLabs）或 `OPENROUTER_API_KEY`（经 OpenRouter 使用同一个声音），不会把它们保存到 `config.json`，也不会在应用中显示。两者都设置时，ElevenLabs 密钥优先，因为它少一跳。设置页会显示当前路线（“直连 ElevenLabs”或“经 OpenRouter”），守护进程两个密钥都找不到时显示“缺少 API 密钥”。对于 systemd 守护进程，把 `ELEVENLABS_API_KEY=...` 或 `OPENROUTER_API_KEY=...` 写进一个文件，用 drop-in（`EnvironmentFile=`）让服务单元读取它，然后重启守护进程。
- **`voice`** 在直连路线上是 ElevenLabs 的音色 ID，留空使用默认音色。在 OpenRouter 路线上它是音色名称（`george`、`sarah`、`adam`、`alice`、`bella`、`bill`、`brian`、`callum`、`charlie`、`chris`、`daniel`、`eric`、`harry`、`jessica`、`laura`、`liam`、`lily`、`matilda`、`river`、`roger`、`will`），设置页以列表提供；其他值（包括音色 ID）一律按 `sarah` 朗读，与直连路线的默认音色相同。`ELEVENLABS_VOICE_ID` 在两条路线上都会覆盖它。只有 ElevenLabs 已保存为朗读声音后才会出现这个列表：先选择并保存，再重新打开“朗读”。
- **本地语音随时待命。** 如果连不上 ElevenLabs（没有密钥、2 秒内没有响应、数据流卡住、ElevenLabs 或 OpenRouter 返回错误），Paseo 会用本地 Kokoro 声音朗读这一句，并在接下来的 30 秒内继续使用它，之后再尝试 ElevenLabs。不会朗读任何关于故障的提示；主机日志只记一条警告。选择 ElevenLabs 会下载本地语音模型作为备用。下载完成前，语音模式显示为不可用。完全没有密钥时，全部由本地语音朗读。
- **朗读速度仍然有效。** 两条路线的 ElevenLabs 都接受 0.7x 到 1.2x。超出这个范围的速度在 ElevenLabs 一侧取最接近的上下限，其余部分由 Paseo 在不改变音调的情况下拉伸音频。

## ElevenLabs Scribe 选项 {#elevenlabs-scribe-option}

ElevenLabs Scribe（v3 Live）可以负责收听：语音模式中你说的话，以及消息框里的口述。它以流式方式工作，所以实时文字照常显示；它会自己识别语言，包括一句话中途切换语言。费用约为每小时发送音频 0.22 美元，词表另有少量附加费用。

在 **设置 > 语音 > 聆听**（语音模式）或 **语音转文字**（口述）中选择 **ElevenLabs**，也可以把 `features.voiceMode.stt.provider` 或 `features.dictation.stt.provider` 设为 `"elevenlabs"`（或设置 `PASEO_VOICE_STT_PROVIDER=elevenlabs`、`PASEO_DICTATION_STT_PROVIDER=elevenlabs`）。主机运行支持该功能的版本后，才会出现这个选项。

```json
{
  "features": {
    "voiceMode": {
      "stt": { "provider": "elevenlabs", "keyterms": ["Throwback32"] }
    }
  }
}
```

- **它需要主机环境中的 `ELEVENLABS_API_KEY`。** OpenRouter 没有实时 Scribe，所以 `OPENROUTER_API_KEY` 在这里无效。守护进程找不到密钥时，设置中会显示“缺少 API 密钥”，在此之前由本地模型收听。
- **听写会把整段录音再听一遍。** 实时文字是分段识别的，段与段交界处的词可能出错。停止听写时，Paseo 会把整段录音发给 Scribe v3，用它的文字替换实时文字。这需要几秒钟，并在实时识别费用之外按每小时音频约 0.20 美元计费。请求失败或耗时过长时，发送实时文字。语音模式不这样做。默认开启；可在 **设置 > 语音 > 听写 > 重听整段录音** 中关闭，或设置 `features.dictation.wholeRecording: false`。
- **本地模型随时待命。** 如果 Scribe 出错（没有网络、额度用完、返回错误）或 3 秒内没有回应，这一轮会改由本地模型从第一个词开始听写，你说的话不会丢失。之后 Paseo 会在 30 秒内继续使用本地模型，再尝试 Scribe。选择 ElevenLabs 会下载本地模型，让它随时可用。
- **`keyterms`** 是 Scribe 应该预期的额外词语，例如人名。Paseo 已经发送一个简短列表（Paseo、Omen、Jarvis、subagent、worktree、fork、OMP、Claude、Opus、FitUp、Fretz、Codex、APK、daemon）；你的词会加在后面，最多 100 个。[词语文件](#word-files)按项目起同样的作用，且无需重启。
- **`language`** 指定一种语言，例如 `"en"`。不设置时由 Scribe 自动识别。
- **语音追踪会记录每一轮由谁听写。** `stt.final` 带有 `provider`；Scribe 出错后由本地模型听写的一轮会多一行 `stt.fallback`，写明原因。

## Mistral Voxtral 选项 {#mistral-voxtral-option}

Mistral 的 Voxtral（realtime 3.1）也可以负责收听：语音模式和消息框里的听写。它是流式的，实时文字照常工作。它收听英语和越南语。Mistral 按发送的音频收费，每小时约 $0.48。

在 **设置 > 语音 > 收听**（语音模式）或 **语音转文字**（听写）中选择 **Voxtral**，也可以把 `features.voiceMode.stt.provider` 或 `features.dictation.stt.provider` 设为 `"mistral"`（或设置 `PASEO_VOICE_STT_PROVIDER=mistral`、`PASEO_DICTATION_STT_PROVIDER=mistral`）。主机版本支持后该选项才会出现。

```json
{
  "features": {
    "voiceMode": {
      "stt": { "provider": "mistral", "keyterms": ["Throwback32"] }
    }
  }
}
```

- **它需要主机环境中的 `MISTRAL_VIBE_API_KEY`**，与“整理我的话”使用同一个密钥。守护进程找不到密钥时，设置中会显示“缺少 API 密钥”，在此之前由本地模型收听。
- **本地模型随时待命。** 如果 Voxtral 出错（没有网络、密钥被拒绝、返回错误）或 4 秒内没有任何回应，这一轮会改由本地模型从第一个词开始听写。之后 Paseo 会在 30 秒内继续使用本地模型，再尝试 Voxtral。选择 Voxtral 会下载本地模型，让它随时可用。
- **`keyterms`** 是 Voxtral 应该预期的额外词语，会加到与 Scribe 相同的内置列表后面。
- **`language`** 指定一种语言，例如 `"en"`，代替默认的英语和越南语组合。
- **语音追踪同样会记录每一轮由谁听写。**

Voxtral 也可以作为朗读声音（TTS 3.1）。在 **设置 > 语音 > 朗读** 中选择 **Voxtral**，或把 `features.voiceMode.tts.provider` 设为 `"mistral"`（或设置 `PASEO_VOICE_TTS_PROVIDER=mistral`）。它使用同一个 `MISTRAL_VIBE_API_KEY`。Mistral 的价格约为每百万字符 13 美元。

- **所有语言使用同一个声音。** 默认是 Rob；设置页列出 Mistral 的预设音色。`config.json` 中的 `voice` 也可以填写保存在你 Mistral 工作区里的音色。
- **很短的越南语句子可能读得含混**，多见于极短或夹杂很多英语单词的句子。在我们的测试中，在 `provider` 旁设置 `"model": "voxtral-mini-tts-3-0"` 读越南语好得多。
- **开口比 ElevenLabs 晚**，每句通常晚 0.5 到 1.5 秒。
- **本地语音随时待命。** 如果 Voxtral 出错或 3 秒内没有音频，Paseo 会用本地声音读这一句，并在之后 30 秒内继续使用本地声音。语音记录中会有一行带原因的 `tts.fallback`。
- **朗读速度仍然有效**：Paseo 在不改变音调的情况下加快或放慢音频。

## 语音朗读的内容 {#what-voice-reads-aloud}

Paseo 会在文字送入语音引擎之前先清理它。围栏代码块会被替换成“Code block”这几个词（每条消息只说一次），文件路径缩短为最后一段，URL 缩短为主机名。行内代码保留其中的词。聊天记录保留原文。语音提示词还会要求 Agent 先给出答案，最多三句短句，并把代码和路径留在屏幕上。

当 Agent 向你提问时，Paseo 会在问题出现的瞬间朗读，不必等 Agent 调用 `speak`：

- **问题卡片**：逐字朗读，然后读出各选项的标签。含多个问题的卡片会一次读一个。卡片等待期间，你接下来说的话会作为它的答案，而不是作为聊天消息发给 Agent；说话也不会打断正在等待这个答案的 Agent 运行。说出选项名（“Redis”“第二个”），或在卡片接受自由文本时直接口述答案。说“repeat”重听问题，说“dismiss”拒绝该问题。只有选项的卡片如果你的回答没有指向任何选项，Paseo 不会猜测，而是重新读一遍选项。
- **权限提示**：会朗读并提示“Answer it on screen”。语音永远不会批准或拒绝它们，因为听错的一声“yes”不应该执行命令。如果你在提示等待时开口，Paseo 会提醒你在屏幕上回答；你的话不会发给 Agent，提示也会保持打开。

每个聊天同一时间只能在一台设备上使用语音模式。第二台设备尝试启动时会看到“此聊天的语音已在另一台设备上开启”。

## 长时间说话 {#long-talks}

你可以一口气说上几分钟。使用本地语音时，Paseo 会在你说话的同时分段转成文字，所以停下后约一秒文字就准备好了；语音面板会随时显示目前已识别的内容。如果你在一句话中途关闭语音，或者文字一直没有出来，录音会保留在主机上（见[语音记录](#the-voice-trace)）。

如果你已经说了 10 秒，而 Paseo 还没有得到任何文字，手机会振动，Paseo 会说一次 “I'm not getting your words.”。继续之前请检查麦克风或耳机。可以在 **设置 > 语音 > 收不到文字时提醒** 中关闭，或将 `features.voiceMode.noTextWarning` 设为 `false`。主机运行支持该功能的版本后，才会出现这一行。

麦克风被唤醒时，手机会在播放唤醒提示音的同时短促振动一下。

## 语音记录 {#the-voice-trace}

主机会记下每一轮语音和消息框中的每一次听写：听到了什么、麦克风音量多大、你停顿了多久、提示音有没有播放，以及你的话去了哪里。在主机上运行 `paseo voice trace <agentId>` 查看，每轮一行；或运行 `paseo voice events <agentId>` 查看每个步骤。记录保留 14 天，并且不会离开主机。

默认还会保留每一轮的录音，方便你回放识别有误的那一轮。可以在 **设置 > 语音 > 保留每轮录音** 中关闭，或将 `features.voiceMode.traceAudio` 设为 `false`。录音总量上限为 5 GB，先删除最旧的。主机运行支持该功能的版本后，才会出现这一行。

文字始终没有出来的一轮会显示为 `lost`，并附上原因。运行 `paseo voice recover <agentId>` 可以把最近的一轮重新转成文字；用 `--turn <id>` 选择其他轮次，用 `--send` 把文字发送给 Agent。

在消息框中，失败的听写会把录音保留在你的设备上，直到你点按重试或 X，即使关闭应用也不会丢失。几秒钟的听写如果没有得到任何文字，现在会说明原因（“The mic sent only silence” 或 “Speech-to-text heard no words”），而不是让输入框保持空白。

## 转录提示词 {#transcription-prompt}

使用 OpenAI Provider（包括兼容服务器）时，Paseo 默认不发送转录提示词。Whisper 系列模型会将 `prompt` 视作转录上下文，指令性文本可能导致转录失真或偏移识别语种。不发送提示词并不能消除静音或背景噪声中的所有幻觉。

如果希望在 OpenAI 听写时偏向项目专有词汇，请在启动 daemon 的同一个终端中导出 `PASEO_DICTATION_TRANSCRIPTION_PROMPT`。空值或仅含空白字符的值会视为未设置。本地 Provider 会忽略此变量，语音模式也从不发送提示词。

```bash
export PASEO_DICTATION_TRANSCRIPTION_PROMPT="Vocabulary: Paseo, TypeScript."
```

## 热重载与环境变量覆盖 {#live-reload-and-environment-overrides}

在 **设置 → 主机 → 语音** 中保存或运行 `paseo reload` 时，对 `features.dictation.*` 和 `features.voiceMode.*` 的更改会实时生效，除非对应路径被部署环境变量覆盖。修改 `providers.local.modelsDir` 则需要运行 `paseo daemon restart`。

`PASEO_VOICE_LLM_PROVIDER` 接受主机上任意有效的已配置 Provider ID，包括内置和自定义 Provider。ElevenLabs 和 OpenRouter 的密钥（`ELEVENLABS_API_KEY`、`OPENROUTER_API_KEY`）只从环境变量读取。完整的语音环境变量列表请参见[环境变量](/docs/reference/configuration#environment-variables)。

## 使用须知 {#operational-notes}

语音模式可以启动并控制 Agent 会话。请像对待直接输入的 Agent 指令一样谨慎对待语音提示词，尤其是在涉及工作目录或破坏性操作时。

开启语音模式或听写时，手机上的音乐和其他音频会继续播放，只是音量变小；结束后恢复原来的音量。在 Android 上，播客类 App 可能会改为暂停，因为 Android 允许播放语音内容的 App 自行决定；语音模式开启期间，在音乐 App 里按播放会结束语音模式。

在 Android 上，语音面板里的麦克风按钮用来选择语音模式和听写使用哪个麦克风：手机自带麦克风、已连接的耳机，或“自动”。Paseo 会在这台手机上记住你的选择。如果记住的耳机没有连接，Android 会自动选择，直到它重新连接。iOS、桌面版和网页版没有麦克风按钮，使用系统的输入设备。
