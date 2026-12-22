import { describe, expect, it } from "vitest";
import {
  EMPTY_EDIT,
  OUTPUT_MAX_PIXELS,
  OUTPUT_MAX_SIDE,
  MAX_ZOOM,
  NO_ZOOM,
  amendEdit,
  applyMatrix,
  clampZoom,
  closeUpRect,
  commitEdit,
  dragCropCorner,
  editedFileName,
  fitViewport,
  heldArea,
  hitCrop,
  hitPin,
  hitText,
  imageToShownMatrix,
  isEdited,
  keptRect,
  moveCrop,
  nextLeaveStep,
  nextMarkNumber,
  normalizeCrop,
  noteBoxPosition,
  numberedEntries,
  numberedListText,
  pinchTextSize,
  pinchZoom,
  planOutput,
  pressureWidth,
  rotateEdit,
  shownSize,
  slideIntoView,
  startHistory,
  toScreen,
  toShown,
  undoEdit,
  zoomViewport,
  type CloseUpMark,
  type Mark,
  type PhotoEdit,
  type PinMark,
  type Point,
  type Rotation,
  type TextMark,
} from "./model";

const IMAGE = { width: 400, height: 300 };

function text(center: Point, label = "note"): TextMark {
  return { kind: "text", color: "#fff", text: label, center, size: 20, widthPerSize: 2 };
}

describe("rotateEdit", () => {
  it("keeps every mark over the photo pixel it was drawn on, turn after turn", () => {
    // Marks drawn at rotation 0, where shown pixels are the photo's own pixels.
    const pixels: Point[] = [
      { x: 10, y: 20 },
      { x: 390, y: 5 },
      { x: 200, y: 290 },
    ];
    let edit: PhotoEdit = {
      ...EMPTY_EDIT,
      marks: [
        { kind: "pen", color: "#f00", width: 4, points: [pixels[0], pixels[1]] },
        { kind: "arrow", color: "#f00", width: 4, from: pixels[1], to: pixels[2] },
        text(pixels[2]),
      ],
    };
    for (const rotation of [90, 180, 270, 0] as Rotation[]) {
      edit = rotateEdit(edit, IMAGE);
      expect(edit.rotation).toBe(rotation);
      const drawnAt = pixels.map((pixel) =>
        applyMatrix(imageToShownMatrix(IMAGE, rotation), pixel),
      );
      const [pen, arrow, note] = edit.marks as [
        Extract<Mark, { kind: "pen" }>,
        Extract<Mark, { kind: "arrow" }>,
        TextMark,
      ];
      expect(pen.points).toEqual([drawnAt[0], drawnAt[1]]);
      expect([arrow.from, arrow.to]).toEqual([drawnAt[1], drawnAt[2]]);
      expect(note.center).toEqual(drawnAt[2]);
    }
  });

  it("turns the crop with the photo so it frames the same part", () => {
    const crop = { x: 100, y: 50, width: 200, height: 100 };
    const turned = rotateEdit({ ...EMPTY_EDIT, crop }, IMAGE);
    const shown = shownSize(IMAGE, 90);
    expect(shown).toEqual({ width: 300, height: 400 });
    expect(turned.crop).toEqual({ x: 150, y: 100, width: 100, height: 200 });
    const corner = applyMatrix(imageToShownMatrix(IMAGE, 90), { x: 100, y: 150 });
    expect(corner).toEqual({ x: 150, y: 100 });
  });

  it("comes back to the starting edit after four turns", () => {
    const edit: PhotoEdit = {
      rotation: 0,
      crop: { x: 12, y: 34, width: 56, height: 78 },
      marks: [
        { kind: "box", color: "#0f0", width: 3, rect: { x: 1, y: 2, width: 30, height: 40 } },
      ],
    };
    let turned = edit;
    for (let i = 0; i < 4; i += 1) turned = rotateEdit(turned, IMAGE);
    expect(turned).toEqual(edit);
  });
});

describe("crop", () => {
  it("lets a crop drawn after a turn reach the turned photo's edges and no further", () => {
    const turned = rotateEdit(EMPTY_EDIT, IMAGE);
    const shown = shownSize(IMAGE, turned.rotation);
    const full = keptRect(turned, IMAGE);
    const dragged = dragCropCorner({
      crop: full,
      corner: "bottomRight",
      point: { x: 1000, y: 1000 },
      shown,
      minSide: 20,
    });
    expect(dragged).toEqual({ x: 0, y: 0, width: 300, height: 400 });
    const squeezed = dragCropCorner({
      crop: full,
      corner: "topLeft",
      point: { x: 1000, y: 1000 },
      shown,
      minSide: 20,
    });
    expect(squeezed).toEqual({ x: 280, y: 380, width: 20, height: 20 });
  });

  it("keeps a moved crop inside the photo", () => {
    const crop = { x: 50, y: 50, width: 100, height: 100 };
    expect(moveCrop(crop, { x: -500, y: 900 }, IMAGE)).toEqual({ ...crop, x: 0, y: 200 });
  });

  it("treats a frame around the whole photo as no crop", () => {
    expect(normalizeCrop({ x: 0, y: 0, width: 400, height: 300 }, IMAGE)).toBeNull();
    const inner = { x: 0, y: 0, width: 399, height: 300 };
    expect(normalizeCrop(inner, IMAGE)).toBe(inner);
  });

  it("grabs the nearest handle in reach, else the inside, else nothing", () => {
    const viewport = fitViewport({
      area: { width: 400, height: 300 },
      shown: IMAGE,
      crop: null,
      cropping: true,
      padding: 0,
    });
    const crop = { x: 100, y: 100, width: 100, height: 100 };
    const hit = (x: number, y: number) => hitCrop({ screen: { x, y }, crop, viewport, reach: 20 });
    expect(hit(105, 95)).toBe("topLeft");
    expect(hit(198, 210)).toBe("bottomRight");
    expect(hit(150, 150)).toBe("inside");
    expect(hit(20, 20)).toBeNull();
  });
});

describe("fitViewport", () => {
  it("shows the whole photo while cropping and only the crop otherwise", () => {
    const crop = { x: 100, y: 0, width: 100, height: 150 };
    const area = { width: 200, height: 300 };
    const cropping = fitViewport({ area, shown: IMAGE, crop, cropping: true, padding: 0 });
    expect(cropping.view).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    expect(cropping.scale).toBe(0.5);
    const drawing = fitViewport({ area, shown: IMAGE, crop, cropping: false, padding: 0 });
    expect(drawing.view).toBe(crop);
    expect(drawing.scale).toBe(2);
    const point = { x: 150, y: 75 };
    expect(toShown(toScreen(point, drawing), drawing)).toEqual(point);
    expect(toScreen(point, drawing)).toEqual({ x: 100, y: 150 });
  });
});

describe("text marks", () => {
  it("finds the topmost note under a point", () => {
    const marks: Mark[] = [text({ x: 100, y: 100 }, "under"), text({ x: 110, y: 100 }, "over")];
    expect(hitText(marks, { x: 105, y: 100 })).toBe(1);
    expect(hitText(marks, { x: 75, y: 100 })).toBe(0);
    expect(hitText(marks, { x: 300, y: 300 })).toBe(-1);
  });

  it("keeps a pinched note between readable and screen-filling", () => {
    expect(pinchTextSize(20, 1.5, 1)).toBe(30);
    expect(pinchTextSize(20, 0.01, 1)).toBe(10);
    expect(pinchTextSize(20, 100, 1)).toBe(160);
    // At half zoom the same screen limits are twice as many photo pixels.
    expect(pinchTextSize(20, 0.01, 0.5)).toBe(20);
  });
});

describe("undo", () => {
  it("steps back across tools one action at a time, a whole drag at once", () => {
    const pen: Mark = {
      kind: "pen",
      color: "#f00",
      width: 4,
      points: [{ x: 1, y: 1 }],
    };
    let history = commitEdit(startHistory(), { ...EMPTY_EDIT, marks: [pen] });
    // The rest of the stroke amends its step instead of adding new ones.
    history = amendEdit(history, {
      ...EMPTY_EDIT,
      marks: [{ ...pen, points: [...pen.points, { x: 9, y: 9 }] }],
    });
    const drawn = history.present;
    history = commitEdit(history, rotateEdit(history.present, IMAGE));
    const turned = history.present;
    history = commitEdit(history, { ...turned, crop: { x: 0, y: 0, width: 10, height: 10 } });
    expect(history.past).toHaveLength(3);

    history = undoEdit(history);
    expect(history.present).toBe(turned);
    history = undoEdit(history);
    expect(history.present).toBe(drawn);
    history = undoEdit(history);
    expect(history.present).toEqual(EMPTY_EDIT);
    expect(isEdited(history.present)).toBe(false);
    expect(undoEdit(history)).toBe(history);
  });
});

describe("planOutput", () => {
  it("keeps a 12 MP photo at full size", () => {
    expect(planOutput({ width: 4000, height: 3000 }, "image/jpeg")).toEqual({
      width: 4000,
      height: 3000,
      scale: 1,
      mimeType: "image/jpeg",
    });
  });

  it("scales a very large photo down under the side and pixel caps", () => {
    const plan = planOutput({ width: 8160, height: 6120 }, "image/jpeg");
    expect(plan.width * plan.height).toBeLessThanOrEqual(OUTPUT_MAX_PIXELS);
    expect(Math.max(plan.width, plan.height)).toBeLessThanOrEqual(OUTPUT_MAX_SIDE);
    expect(plan.width / plan.height).toBeCloseTo(8160 / 6120, 2);
    const panorama = planOutput({ width: 20_000, height: 1000 }, "image/jpeg");
    expect(panorama.width).toBe(OUTPUT_MAX_SIDE);
  });

  it("saves screenshots as PNG and everything else as JPEG", () => {
    expect(planOutput({ width: 10, height: 10 }, "image/png").mimeType).toBe("image/png");
    expect(planOutput({ width: 10, height: 10 }, "image/heic").mimeType).toBe("image/jpeg");
  });
});

describe("editedFileName", () => {
  it("marks the name as edited and matches the saved format", () => {
    expect(editedFileName("IMG_0001.HEIC", "image/jpeg")).toBe("IMG_0001-edited.jpg");
    expect(editedFileName("shot.png", "image/png")).toBe("shot-edited.png");
    expect(editedFileName(null, "image/jpeg")).toBe("photo-edited.jpg");
  });
});

function pin(number: number, at: Point, note = ""): PinMark {
  return { kind: "pin", color: "#f00", number, at, radius: 10, note };
}

function closeUp(number: number, points: Point[]): CloseUpMark {
  return { kind: "closeup", color: "#facc15", number, width: 4, points, radius: 10 };
}

describe("pin numbers", () => {
  it("starts at the photo's first number and counts past every pin and close-up", () => {
    expect(nextMarkNumber([], 1)).toBe(1);
    // A second edit of the same photo goes on from where the first stopped.
    expect(nextMarkNumber([], 4)).toBe(4);
    const marks: Mark[] = [
      pin(1, { x: 0, y: 0 }),
      closeUp(2, [{ x: 5, y: 5 }]),
      text({ x: 1, y: 1 }),
    ];
    expect(nextMarkNumber(marks, 1)).toBe(3);
  });

  it("gives an undone pin's number to the next pin", () => {
    let history = commitEdit(startHistory(), { ...EMPTY_EDIT, marks: [pin(1, { x: 0, y: 0 })] });
    const two = [...history.present.marks, pin(2, { x: 9, y: 9 })];
    history = commitEdit(history, { ...history.present, marks: two });
    history = undoEdit(history);
    expect(nextMarkNumber(history.present.marks, 1)).toBe(2);
  });

  it("finds the topmost pin under a fingertip, with some slack round the circle", () => {
    const marks: Mark[] = [pin(1, { x: 50, y: 50 }), pin(2, { x: 56, y: 50 })];
    expect(hitPin(marks, { x: 52, y: 50 })).toBe(1);
    expect(hitPin(marks, { x: 36, y: 50 })).toBe(0);
    expect(hitPin(marks, { x: 100, y: 100 })).toBe(-1);
  });

  it("keeps pins and close-up loops on their pixels when the photo turns", () => {
    const pixels: Point[] = [
      { x: 10, y: 20 },
      { x: 390, y: 5 },
    ];
    let edit: PhotoEdit = { ...EMPTY_EDIT, marks: [pin(1, pixels[0]), closeUp(2, pixels)] };
    for (const rotation of [90, 180, 270] as Rotation[]) {
      edit = rotateEdit(edit, IMAGE);
      const drawnAt = pixels.map((pixel) =>
        applyMatrix(imageToShownMatrix(IMAGE, rotation), pixel),
      );
      const [turnedPin, turnedLoop] = edit.marks as [PinMark, CloseUpMark];
      expect(turnedPin.at).toEqual(drawnAt[0]);
      expect(turnedLoop.points).toEqual(drawnAt);
    }
  });
});

describe("numberedListText", () => {
  it("lists every pin and close-up in number order, empty notes as a bare number", () => {
    const marks: Mark[] = [
      pin(3, { x: 0, y: 0 }, "  Remove "),
      closeUp(2, [{ x: 1, y: 1 }]),
      text({ x: 5, y: 5 }, "not listed"),
      pin(1, { x: 2, y: 2 }),
    ];
    const entries = numberedEntries({
      marks,
      closeUpLine: (number) => `Close-up of ${number} (attached)`,
    });
    expect(entries.map((entry) => entry.number)).toEqual([1, 2, 3]);
    expect(numberedListText(entries)).toBe("1:\n2: Close-up of 2 (attached)\n3: Remove");
  });

  it("is empty for a photo with no pins or close-ups", () => {
    const entries = numberedEntries({ marks: [text({ x: 5, y: 5 })], closeUpLine: String });
    expect(entries).toEqual([]);
    expect(numberedListText(entries)).toBe("");
  });
});

describe("closeUpRect", () => {
  const loop: Point[] = [
    { x: 100, y: 100 },
    { x: 140, y: 120 },
    { x: 120, y: 110 },
  ];

  it("frames the loop with room round it on whole shown pixels", () => {
    expect(closeUpRect(loop, { x: 0, y: 0, width: 400, height: 300 })).toEqual({
      x: 92,
      y: 92,
      width: 56,
      height: 36,
    });
  });

  it("stays inside the crop and gives nothing for a loop outside it", () => {
    const nearCorner = [
      { x: 2.5, y: 3 },
      { x: 50, y: 40.2 },
    ];
    expect(closeUpRect(nearCorner, { x: 0, y: 0, width: 400, height: 300 })).toEqual({
      x: 0,
      y: 0,
      width: 58,
      height: 49,
    });
    const crop = { x: 200, y: 150, width: 100, height: 100 };
    expect(closeUpRect(loop, crop)).toBeNull();
  });

  it("frames the same photo pixels after the photo turns", () => {
    const edit = rotateEdit({ ...EMPTY_EDIT, marks: [closeUp(1, loop)] }, IMAGE);
    const [turned] = edit.marks as [CloseUpMark];
    const rect = closeUpRect(turned.points, keptRect(edit, IMAGE));
    // The unturned frame {92, 92, 56 x 36} turned a quarter clockwise in the 400 x 300 photo.
    expect(rect).toEqual({ x: 172, y: 92, width: 36, height: 56 });
  });
});

describe("nextLeaveStep", () => {
  const drawn = { saving: false, textOpen: false, noteOpen: false, edited: true };

  it("closes an open box first, then leaves a kept drawing without asking", () => {
    expect(nextLeaveStep({ ...drawn, noteOpen: true, keepsDrawing: true })).toBe("close-note");
    expect(nextLeaveStep({ ...drawn, textOpen: true, keepsDrawing: true })).toBe("close-text");
    expect(nextLeaveStep({ ...drawn, keepsDrawing: true })).toBe("leave");
  });

  it("asks before a drawing that is not kept is thrown away, and never leaves while it saves", () => {
    expect(nextLeaveStep({ ...drawn, keepsDrawing: false })).toBe("ask");
    expect(nextLeaveStep({ ...drawn, edited: false, keepsDrawing: false })).toBe("leave");
    expect(nextLeaveStep({ ...drawn, saving: true, keepsDrawing: true })).toBe("wait");
  });
});

describe("pencil zoom", () => {
  const area = { width: 400, height: 600 };
  const base = fitViewport({
    area,
    shown: IMAGE,
    crop: null,
    cropping: false,
    padding: 0,
  });

  it("maps screen and photo points both ways at any zoom", () => {
    const zoomed = zoomViewport(base, { scale: 2.5, offset: { x: -130, y: -40 } });
    const point = { x: 123, y: 45 };
    const back = toShown(toScreen(point, zoomed), zoomed);
    expect(back.x).toBeCloseTo(point.x);
    expect(back.y).toBeCloseTo(point.y);
  });

  it("keeps the photo point under the fingers while they spread and slide", () => {
    const start = { scale: 1.5, offset: { x: -50, y: -20 } };
    const startFocal = { x: 180, y: 300 };
    const under = toShown(startFocal, zoomViewport(base, start));
    const focal = { x: 210, y: 280 };
    const next = pinchZoom({ start, startFocal, focal, pinchScale: 2 });
    expect(next.scale).toBe(3);
    const after = toShown(focal, zoomViewport(base, next));
    expect(after.x).toBeCloseTo(under.x);
    expect(after.y).toBeCloseTo(under.y);
  });

  it("never zooms out past the fitted photo or in past the limit", () => {
    const startFocal = { x: 100, y: 100 };
    const out = pinchZoom({ start: NO_ZOOM, startFocal, focal: startFocal, pinchScale: 0.4 });
    expect(clampZoom(out, base, area)).toEqual(NO_ZOOM);
    const far = pinchZoom({ start: NO_ZOOM, startFocal, focal: startFocal, pinchScale: 50 });
    expect(far.scale).toBe(MAX_ZOOM);
  });

  it("keeps the canvas middle over the photo when a pan throws it away", () => {
    const thrown = clampZoom({ scale: 2, offset: { x: 5000, y: -5000 } }, base, area);
    const middle = toShown({ x: area.width / 2, y: area.height / 2 }, zoomViewport(base, thrown));
    expect(middle.x).toBeCloseTo(0);
    expect(middle.y).toBeCloseTo(IMAGE.height);
  });
});

describe("a pin's note while the keyboard is up", () => {
  const area = { width: 400, height: 600 };
  const fitted = fitViewport({ area, shown: IMAGE, crop: null, cropping: false, padding: 0 });
  const room = { width: 400, height: 260 };
  const boxHeight = 48;

  it("keeps the photo's size in a container that shrinks for the keyboard", () => {
    const shrunk = { width: 400, height: 130 };
    const held = heldArea({ held: area, measured: shrunk, holding: true });
    expect(held).toBe(area);
    // The pin still clears the short space, at the size the photo had.
    const low = { at: { x: 200, y: 290 }, radius: 10 };
    const slid = slideIntoView(fitted, low, shrunk.height);
    expect(slid.scale).toBe(fitted.scale);
    expect(toScreen(low.at, slid).y).toBeLessThan(shrunk.height);
  });

  it("fits the photo again when the canvas changes for any other reason", () => {
    const shorter = { width: 400, height: 300 };
    const turned = { width: 700, height: 200 };
    const taller = { width: 400, height: 700 };
    expect(heldArea({ held: area, measured: shorter, holding: false })).toBe(shorter);
    expect(heldArea({ held: area, measured: turned, holding: true })).toBe(turned);
    expect(heldArea({ held: area, measured: taller, holding: true })).toBe(taller);
    expect(heldArea({ held: null, measured: shorter, holding: true })).toBe(shorter);
  });

  it("slides the photo only as far as the pin needs to clear the keyboard", () => {
    const high = { at: { x: 200, y: 20 }, radius: 10 };
    expect(slideIntoView(fitted, high, room.height)).toBe(fitted);

    const low = { at: { x: 200, y: 290 }, radius: 10 };
    expect(slideIntoView(fitted, low, area.height)).toBe(fitted);
    const slid = slideIntoView(fitted, low, room.height);
    expect(slid.scale).toBe(fitted.scale);
    expect(slid.origin.x).toBe(fitted.origin.x);
    expect(toScreen(low.at, slid).y + low.radius * slid.scale).toBe(room.height - 8);
  });

  it("keeps a zoomed-in pin in view too", () => {
    const zoomed = zoomViewport(fitted, { scale: 4, offset: { x: -600, y: -900 } });
    const mark = { at: { x: 200, y: 150 }, radius: 3 };
    const slid = slideIntoView(zoomed, mark, room.height);
    expect(toScreen(mark.at, slid).y + mark.radius * slid.scale).toBe(room.height - 8);
    expect(slid.scale).toBe(zoomed.scale);
  });

  it("puts the box beside the pin, never on it and never past the free part", () => {
    for (let y = 0; y <= IMAGE.height; y += 10) {
      const mark = { at: { x: 200, y }, radius: 10 };
      const viewport = slideIntoView(fitted, mark, room.height);
      const at = toScreen(mark.at, viewport);
      const place = noteBoxPosition({ mark, viewport, room, boxWidth: 220 });
      const top = "top" in place ? place.top : room.height - place.bottom - boxHeight;
      expect(top).toBeGreaterThanOrEqual(8);
      expect(top + boxHeight).toBeLessThanOrEqual(room.height - 8);
      const clearOfPin = top >= at.y + 10 || top + boxHeight <= at.y - 10;
      expect(clearOfPin).toBe(true);
    }
  });

  it("keeps the box inside the sides for a pin at the edge", () => {
    const left = (x: number) =>
      noteBoxPosition({
        mark: { at: { x, y: 0 }, radius: 10 },
        viewport: fitted,
        room,
        boxWidth: 220,
      }).left;
    expect(left(0)).toBe(8);
    expect(left(400)).toBe(400 - 220 - 8);
  });
});

describe("pressureWidth", () => {
  it("draws a light touch thinner and a firm press thicker, within limits", () => {
    const light = pressureWidth(4, 0.05);
    const firm = pressureWidth(4, 1);
    expect(light).toBeLessThan(4);
    expect(firm).toBeGreaterThan(4);
    expect(pressureWidth(4, 0)).toBeCloseTo(1.2);
    expect(pressureWidth(4, 3)).toBeCloseTo(8.8);
  });
});
