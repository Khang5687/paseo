// Lab only. taps <device> <ms>,D,<x>,<y>,<id> <ms>,U ...: touches at exact times. Prints the real ms.
#include <fcntl.h>
#include <linux/input.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static int glass;
static struct input_event batch[16];
static int size;
static void put(int type, int code, int value) {
  memset(&batch[size], 0, sizeof batch[size]);
  batch[size].type = type;
  batch[size].code = code;
  batch[size++].value = value;
}
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}
int main(int argc, char **argv) {
  glass = open(argv[1], O_WRONLY);
  if (glass < 0) return perror("open"), 1;
  double start = now();
  for (int i = 2; i < argc; i++) {
    double at;
    int x, y, id;
    int down = sscanf(argv[i], "%lf,D,%d,%d,%d", &at, &x, &y, &id) == 4;
    if (!down) sscanf(argv[i], "%lf", &at);
    double left = start + at - now();
    if (left > 0) usleep((useconds_t)(left * 1000));
    size = 0;
    put(EV_ABS, ABS_MT_SLOT, 0);
    put(EV_ABS, ABS_MT_TRACKING_ID, down ? id : -1);
    if (down) {
      put(EV_ABS, ABS_MT_TOOL_TYPE, MT_TOOL_FINGER);
      put(EV_ABS, ABS_MT_POSITION_X, x);
      put(EV_ABS, ABS_MT_POSITION_Y, y);
      put(EV_ABS, ABS_MT_PRESSURE, 1024);
    }
    put(EV_KEY, BTN_TOUCH, down);
    put(EV_SYN, SYN_REPORT, 0);
    double wrote = now();
    if (write(glass, batch, sizeof batch[0] * size) < 0) return perror("write"), 1;
    printf("%.1f\n", wrote - start);
  }
  return 0;
}
