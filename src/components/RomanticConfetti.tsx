import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';

export interface CelebrationBurst {
  id: number;
  kind: 'photo' | 'wish';
  message: string;
}

interface RomanticConfettiProps {
  burst: CelebrationBurst | null;
}

type ParticleShape = 'petal' | 'ribbon' | 'leaf';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  rotationSpeed: number;
  tilt: number;
  tiltSpeed: number;
  swayPhase: number;
  swaySpeed: number;
  color: string;
  shimmerColor: string;
  shape: ParticleShape;
  alpha: number;
}

const ROMANTIC_COLORS: { base: string; shimmer: string; shape: ParticleShape }[] = [
  { base: '#E6D1A7', shimmer: '#FFF4D6', shape: 'ribbon' }, // Champagne gold
  { base: '#C9A96E', shimmer: '#F3E5AB', shape: 'ribbon' }, // Warm gold foil
  { base: '#F5C2CC', shimmer: '#FFE4EA', shape: 'petal' },  // Blush rose petal
  { base: '#E899AA', shimmer: '#FAD4DD', shape: 'petal' },  // Dusty rose petal
  { base: '#FAF5EB', shimmer: '#FFFFFF', shape: 'petal' },  // Ivory blossom
  { base: '#74C69D', shimmer: '#B7E4C7', shape: 'leaf' },   // Olive / sage leaf
  { base: '#2D6A4F', shimmer: '#52B788', shape: 'leaf' },   // Forest emerald leaf
];

export function RomanticConfetti({ burst }: RomanticConfettiProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [banner, setBanner] = useState<{ id: number; message: string } | null>(null);
  const [animating, setAnimating] = useState(false);

  useEffect(() => {
    if (!burst) return;

    setBanner({ id: burst.id, message: burst.message });
    const bannerTimer = window.setTimeout(() => {
      setBanner((curr) => (curr?.id === burst.id ? null : curr));
    }, 3400);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      setAnimating(false);
      return () => window.clearTimeout(bannerTimer);
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      return () => window.clearTimeout(bannerTimer);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return () => window.clearTimeout(bannerTimer);
    }

    setAnimating(true);

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const width = window.innerWidth;
    const height = window.innerHeight;
    const count = width < 640 ? 64 : 96;
    const particles: Particle[] = [];

    for (let i = 0; i < count; i += 1) {
      const swatch = ROMANTIC_COLORS[i % ROMANTIC_COLORS.length];
      // Dual top-side romantic shower + gentle center drift
      const originZone = i % 3;
      const startX =
        originZone === 0
          ? width * (0.14 + Math.random() * 0.24)
          : originZone === 1
            ? width * (0.62 + Math.random() * 0.24)
            : width * (0.28 + Math.random() * 0.44);
      const startY = -20 - Math.random() * 140;

      particles.push({
        x: startX,
        y: startY,
        vx: (Math.random() - 0.5) * 4.2,
        vy: 1.6 + Math.random() * 2.8,
        size: swatch.shape === 'petal' ? 7 + Math.random() * 6 : 6 + Math.random() * 5,
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 0.08,
        tilt: Math.random() * Math.PI * 2,
        tiltSpeed: 0.04 + Math.random() * 0.06,
        swayPhase: Math.random() * Math.PI * 2,
        swaySpeed: 0.03 + Math.random() * 0.03,
        color: swatch.base,
        shimmerColor: swatch.shimmer,
        shape: swatch.shape,
        alpha: 0.94,
      });
    }

    const durationMs = 3400;
    const startedAt = performance.now();
    let rafId = 0;

    const drawParticle = (p: Particle) => {
      const flipScaleY = Math.cos(p.tilt);
      const isHighlight = Math.abs(flipScaleY) < 0.45;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.scale(1, flipScaleY);
      ctx.fillStyle = isHighlight ? p.shimmerColor : p.color;

      if (p.shape === 'petal') {
        // Soft curved rose petal contour
        const s = p.size;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.bezierCurveTo(s * 0.95, -s * 0.55, s * 0.85, s * 0.65, 0, s * 0.85);
        ctx.bezierCurveTo(-s * 0.85, s * 0.65, -s * 0.95, -s * 0.55, 0, -s);
        ctx.fill();
      } else if (p.shape === 'leaf') {
        // Tapered olive / botanical leaf
        const s = p.size;
        ctx.beginPath();
        ctx.moveTo(0, -s * 1.1);
        ctx.quadraticCurveTo(s * 0.72, 0, 0, s * 1.1);
        ctx.quadraticCurveTo(-s * 0.72, 0, 0, -s * 1.1);
        ctx.fill();
      } else {
        // Tapered champagne foil ribbon
        const w = p.size * 1.35;
        const h = p.size * 0.58;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 2);
        ctx.fill();
      }

      ctx.restore();
    };

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const progress = Math.min(1, elapsed / durationMs);

      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      let aliveCount = 0;
      for (const p of particles) {
        p.swayPhase += p.swaySpeed;
        p.vx *= 0.985;
        p.vy = Math.min(4.2, p.vy + 0.032);
        p.x += p.vx + Math.sin(p.swayPhase) * 0.85;
        p.y += p.vy;
        p.rotation += p.rotationSpeed;
        p.tilt += p.tiltSpeed;

        if (progress > 0.68) {
          p.alpha = Math.max(0, (1 - progress) / 0.32);
        }

        if (p.alpha > 0.01 && p.y < height + 40) {
          aliveCount += 1;
          drawParticle(p);
        }
      }

      if (progress < 1 && aliveCount > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        setAnimating(false);
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.clearTimeout(bannerTimer);
      setAnimating(false);
    };
  }, [burst]);

  if (!animating && !banner) return null;

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`fixed inset-0 z-[70] w-full h-full pointer-events-none ${
          animating ? 'block' : 'hidden'
        }`}
      />

      {banner && (
        <div
          key={banner.id}
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[71] pointer-events-none px-4 py-2.5 rounded-xl bg-[#18181B]/92 dark:bg-[#141416]/95 border border-[#C9A96E]/60 text-white shadow-xl backdrop-blur-xs flex items-center gap-2 text-xs font-medium whitespace-nowrap animate-cinematic-fade"
        >
          <Sparkles className="w-3.5 h-3.5 text-[#E6D1A7] shrink-0" aria-hidden="true" />
          <span>{banner.message}</span>
        </div>
      )}
    </>
  );
}
