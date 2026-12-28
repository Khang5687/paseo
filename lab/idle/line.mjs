// The way between the phone and the host, as slow as the parent process says (bytes a second on the way up).
import { connect, createServer } from "node:net";

let slowUp = 0;
process.on("message", (bytes) => {
  slowUp = bytes;
  process.send("done");
});
process.on("disconnect", () => process.exit(0));
createServer((socket) => {
  const far = connect(6812, "127.0.0.1");
  far.pipe(socket);
  let free = 0;
  socket.on("data", (chunk) => {
    if (slowUp === 0) return void far.write(chunk);
    socket.pause();
    free = Math.max(free, Date.now()) + (chunk.length / slowUp) * 1000;
    setTimeout(() => (far.write(chunk), socket.resume()), free - Date.now());
  });
  for (const [one, other] of [[socket, far], [far, socket]]) {
    one.on("error", () => {});
    one.on("close", () => other.destroy());
  }
}).listen(6813, "127.0.0.1");
