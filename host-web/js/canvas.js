// Renders a canvas-tier scene (draw-op list) onto a 2D context. The app emits
// ops as data via canvas.present; the OS draws them here. No app pixel access.

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} sceneStr JSON { w, h, ops: [...] }
 * @returns {{w:number,h:number}|null}
 */
export const drawScene = (ctx, sceneStr) => {
  let scene;
  try {
    scene = JSON.parse(sceneStr);
  } catch {
    return null;
  }
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  for (const o of scene.ops || []) {
    switch (o.op) {
      case "clear":
        ctx.fillStyle = o.color;
        ctx.fillRect(0, 0, scene.w, scene.h);
        break;
      case "rect":
        ctx.fillStyle = o.color;
        ctx.fillRect(o.x, o.y, o.w, o.h);
        break;
      case "circle":
        ctx.fillStyle = o.color;
        ctx.beginPath();
        ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
        ctx.fill();
        break;
      case "line":
        ctx.strokeStyle = o.color;
        ctx.lineWidth = o.width || 2;
        ctx.beginPath();
        ctx.moveTo(o.x1, o.y1);
        ctx.lineTo(o.x2, o.y2);
        ctx.stroke();
        break;
      case "text":
        ctx.fillStyle = o.color;
        ctx.font = `bold ${o.size || 16}px system-ui, "Segoe UI", sans-serif`;
        ctx.fillText(o.text ?? "", o.x, o.y);
        break;
      case "sprite": {
        // Pixel grid: each char -> palette color (missing = transparent).
        const s = o.scale || 1;
        const rows = o.rows || [];
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          for (let c = 0; c < row.length; c++) {
            const color = o.palette && o.palette[row[c]];
            if (!color) continue;
            ctx.fillStyle = color;
            ctx.fillRect(o.x + c * s, o.y + r * s, s, s);
          }
        }
        break;
      }
    }
  }
  return { w: scene.w, h: scene.h };
};
