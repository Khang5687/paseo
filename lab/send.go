package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

const (
	maxImageBytes = 16 << 20  // WhatsApp image limit
	maxFileBytes  = 100 << 20 // conservative cap for documents
	thumbMaxSide  = 72
)

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

type sendResult struct {
	OK     bool     `json:"ok"`
	MsgID  *string  `json:"msg_id"`
	MsgIDs []string `json:"msg_ids"`
	Error  *string  `json:"error"`
	// NotSent: the part it stopped at certainly did not go out. False means unknown, never "it did".
	NotSent bool `json:"not_sent"`
}

type outgoing struct {
	kind string // text|image|file
	path string
	data []byte
	mime string
}

// parseTarget accepts user (@s.whatsapp.net), LID (@lid) and group (@g.us) JIDs.
// Device suffixes are dropped: messages go to the chat, whatsmeow fans out to devices.
func parseTarget(s string) (types.JID, error) {
	jid, err := types.ParseJID(strings.TrimSpace(s))
	if err != nil {
		return types.JID{}, err
	}
	switch jid.Server {
	case types.DefaultUserServer, types.HiddenUserServer, types.GroupServer:
	default:
		return types.JID{}, fmt.Errorf("unsupported chat server %q (want s.whatsapp.net, lid or g.us)", jid.Server)
	}
	if jid.User == "" {
		return types.JID{}, errors.New("empty JID user")
	}
	return jid.ToNonAD(), nil
}

func loadAttachment(kind, path string) (outgoing, error) {
	st, err := os.Stat(path)
	if err != nil {
		return outgoing{}, err
	}
	if !st.Mode().IsRegular() {
		return outgoing{}, fmt.Errorf("%s: not a regular file", path)
	}
	limit := int64(maxFileBytes)
	if kind == "image" {
		limit = maxImageBytes
	}
	if st.Size() == 0 || st.Size() > limit {
		return outgoing{}, fmt.Errorf("%s: size %d outside 1..%d bytes", filepath.Base(path), st.Size(), limit)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return outgoing{}, err
	}
	mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(path)))
	if mt == "" {
		mt = http.DetectContentType(data)
	}
	if i := strings.IndexByte(mt, ';'); i >= 0 {
		mt = strings.TrimSpace(mt[:i])
	}
	if kind == "image" {
		sniffed := http.DetectContentType(data)
		switch sniffed {
		case "image/jpeg", "image/png", "image/webp":
			mt = sniffed
		default:
			return outgoing{}, fmt.Errorf("%s: image type %s not supported (jpeg/png/webp); send it with --file", filepath.Base(path), sniffed)
		}
	}
	if mt == "" {
		mt = "application/octet-stream"
	}
	return outgoing{kind: kind, path: path, data: data, mime: mt}, nil
}

// imageMeta returns dimensions and a small JPEG thumbnail (nil if not decodable, e.g. webp).
func imageMeta(data []byte) (w, h uint32, thumb []byte) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return 0, 0, nil
	}
	b := img.Bounds()
	w, h = uint32(b.Dx()), uint32(b.Dy())
	tw, th := b.Dx(), b.Dy()
	if tw >= th && tw > thumbMaxSide {
		th, tw = max(1, th*thumbMaxSide/tw), thumbMaxSide
	} else if th > tw && th > thumbMaxSide {
		tw, th = max(1, tw*thumbMaxSide/th), thumbMaxSide
	}
	dst := image.NewRGBA(image.Rect(0, 0, tw, th))
	for y := range th {
		sy := b.Min.Y + y*b.Dy()/th
		for x := range tw {
			dst.Set(x, y, img.At(b.Min.X+x*b.Dx()/tw, sy))
		}
	}
	var buf bytes.Buffer
	if jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 60}) == nil {
		thumb = buf.Bytes()
	}
	return w, h, thumb
}

func buildMessage(ctx context.Context, cli *whatsmeow.Client, o outgoing, caption string) (*waE2E.Message, error) {
	switch o.kind {
	case "text":
		// Plain conversation message: no link preview is generated or attached.
		return &waE2E.Message{Conversation: proto.String(caption)}, nil
	case "image":
		up, err := cli.Upload(ctx, o.data, whatsmeow.MediaImage)
		if err != nil {
			return nil, fmt.Errorf("upload image %s: %w", filepath.Base(o.path), err)
		}
		w, h, thumb := imageMeta(o.data)
		im := &waE2E.ImageMessage{
			URL:           proto.String(up.URL),
			DirectPath:    proto.String(up.DirectPath),
			MediaKey:      up.MediaKey,
			Mimetype:      proto.String(o.mime),
			FileEncSHA256: up.FileEncSHA256,
			FileSHA256:    up.FileSHA256,
			FileLength:    proto.Uint64(up.FileLength),
			JPEGThumbnail: thumb,
		}
		if w > 0 && h > 0 {
			im.Width, im.Height = proto.Uint32(w), proto.Uint32(h)
		}
		if caption != "" {
			im.Caption = proto.String(caption)
		}
		return &waE2E.Message{ImageMessage: im}, nil
	case "file":
		up, err := cli.Upload(ctx, o.data, whatsmeow.MediaDocument)
		if err != nil {
			return nil, fmt.Errorf("upload file %s: %w", filepath.Base(o.path), err)
		}
		name := filepath.Base(o.path)
		return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
			URL:           proto.String(up.URL),
			DirectPath:    proto.String(up.DirectPath),
			MediaKey:      up.MediaKey,
			Mimetype:      proto.String(o.mime),
			FileEncSHA256: up.FileEncSHA256,
			FileSHA256:    up.FileSHA256,
			FileLength:    proto.Uint64(up.FileLength),
			FileName:      proto.String(name),
			Title:         proto.String(name),
		}}, nil
	}
	return nil, fmt.Errorf("unknown kind %q", o.kind)
}

// sendRequest is the wire form of a send (CLI -> daemon over wa.sock, or direct).
type sendRequest struct {
	To     string   `json:"to"`
	Text   string   `json:"text"`
	Images []string `json:"images"`
	Files  []string `json:"files"`
	Token  string   `json:"token,omitempty"` // one-time approval token (CHATBRIDGE_SEND_TOKEN), see approval.go
}

func sendCmd(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("send", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	to := fs.String("to", "", "target chat JID")
	text := fs.String("text", "", "message text (caption of the first image if any)")
	textStdin := fs.Bool("text-stdin", false, "read message text from stdin (keeps it out of the process list)")
	asJSON := fs.Bool("json", false, "print JSON result")
	var images, files multiFlag
	fs.Var(&images, "image", "image path (repeatable)")
	fs.Var(&files, "file", "document path (repeatable)")

	res := sendResult{MsgIDs: []string{}}
	if err := fs.Parse(args); err != nil {
		res.fail(err)
	} else if fs.NArg() > 0 {
		res.fail(fmt.Errorf("unexpected arguments: %v", fs.Args()))
	} else if *textStdin && *text != "" {
		res.fail(errors.New("use either --text or --text-stdin"))
	} else {
		if *textStdin {
			b, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
			if err != nil {
				res.fail(fmt.Errorf("read stdin: %w", err))
			}
			*text = string(b)
		}
		if res.Error == nil {
			req := sendRequest{To: *to, Text: *text, Images: absAll(images), Files: absAll(files), Token: os.Getenv(sendTokenEnv)}
			// Validate locally first so a bad request never touches the connection.
			if _, _, err := prepareSend(req); err != nil {
				res.fail(err)
			} else if req.Token == "" {
				res.fail(errNotApproved) // refuse before connecting; doSend still spends the token
			} else if err := runOp(ctx, ipcRequest{Op: "send", Send: &req}, &res); err != nil {
				res.fail(err)
			}
		}
	}
	res.finalize()
	if *asJSON {
		printJSON(res)
	} else if res.OK {
		fmt.Println("sent", strings.Join(res.MsgIDs, " "))
	} else {
		fmt.Fprintln(os.Stderr, "error:", msg(res.Error), "sent:", len(res.MsgIDs))
	}
	if res.OK {
		return 0
	}
	return 1
}

func absAll(paths []string) []string {
	out := make([]string, 0, len(paths))
	for _, p := range paths {
		if a, err := filepath.Abs(p); err == nil {
			p = a
		}
		out = append(out, p)
	}
	return out
}

func (r *sendResult) fail(err error) {
	if r.Error == nil {
		m := err.Error()
		r.Error = &m
	}
}

func (r *sendResult) finalize() {
	if r.MsgIDs == nil {
		r.MsgIDs = []string{}
	}
	r.OK = r.Error == nil && len(r.MsgIDs) > 0
	r.MsgID = nil
	if len(r.MsgIDs) > 0 {
		r.MsgID = &r.MsgIDs[0]
	}
}

// prepareSend validates the target and reads every attachment before anything is
// sent, so a bad path never results in a half-sent batch.
func prepareSend(req sendRequest) (types.JID, []outgoing, error) {
	if req.To == "" {
		return types.JID{}, nil, errors.New("--to is required")
	}
	target, err := parseTarget(req.To)
	if err != nil {
		return types.JID{}, nil, fmt.Errorf("bad --to: %w", err)
	}
	if req.Text == "" && len(req.Images) == 0 && len(req.Files) == 0 {
		return types.JID{}, nil, errors.New("nothing to send: give --text, --image or --file")
	}
	var queue []outgoing
	if req.Text != "" && len(req.Images) == 0 {
		queue = append(queue, outgoing{kind: "text"})
	}
	for _, p := range req.Images {
		o, err := loadAttachment("image", p)
		if err != nil {
			return types.JID{}, nil, err
		}
		queue = append(queue, o)
	}
	for _, p := range req.Files {
		o, err := loadAttachment("file", p)
		if err != nil {
			return types.JID{}, nil, err
		}
		queue = append(queue, o)
	}
	return target, queue, nil
}

// doSend sends on an open session and records each sent message to wa-live
// (our own sends produce no incoming event on this device).
func doSend(ctx context.Context, s *session, req sendRequest) sendResult {
	res := sendResult{MsgIDs: []string{}}
	target, queue, err := prepareSend(req)
	if err != nil {
		res.fail(err)
		return res
	}
	// Validation passed; now the owner's yes. Nothing below runs without a spent approval token.
	if err := checkApproval(ctx, req, queue); err != nil {
		res.fail(err)
		res.NotSent = true
		return res
	}
	captionUsed := false
	for _, o := range queue {
		caption := ""
		if (o.kind == "text" || o.kind == "image") && !captionUsed {
			caption, captionUsed = req.Text, true
		}
		mctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		m, err := buildMessage(mctx, s.cli, o, caption)
		if err != nil {
			cancel()
			res.fail(err)
			res.NotSent = true // uploading a file puts nothing in the chat
			return res
		}
		// SendMessage returns only after the server acks the message node.
		resp, err := s.cli.SendMessage(mctx, target, m)
		cancel()
		if err != nil {
			res.fail(fmt.Errorf("send %s: %w", o.kind, err))
			res.NotSent = errors.Is(err, whatsmeow.ErrServerReturnedError)
			return res
		}
		res.MsgIDs = append(res.MsgIDs, resp.ID)
		s.rec.record(types.MessageInfo{
			MessageSource: types.MessageSource{Chat: target, Sender: s.cli.Store.ID.ToNonAD(), IsFromMe: true, IsGroup: target.Server == types.GroupServer},
			ID:            resp.ID, Timestamp: resp.Timestamp,
		}, m, o.data, filepath.Base(o.path))
		if err := s.pendingFatal(); err != nil {
			res.fail(err)
			return res
		}
	}
	return res
}

func msg(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
