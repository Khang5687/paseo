import { describe, expect, it } from "vitest";
import {
  EMPTY_EDIT,
  OUTPUT_MAX_PIXELS,
  OUTPUT_MAX_SIDE,
  amendEdit,
  applyMatrix,
  commitEdit,
  dragCropCorner,
  editedFileName,
  fitViewport,
  hitCrop,
  hitText,
  imageToShownMatrix,
  isEdited,
  keptRect,
  moveCrop,
  normalizeCrop,
  pinchTextSize,
  planOutput,
  rotateEdit,
  shownSize,
  startHistory,
  toScreen,
  toShown,
  undoEdit,
  type Mark,
  type PhotoEdit,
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
