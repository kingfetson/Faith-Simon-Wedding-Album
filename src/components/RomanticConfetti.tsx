import { useEffect, useRef, useState } from 'react';
import { Heart, Sparkles } from 'lucide-react';
import type { ConfettiIntensity } from '../types/album';

export interface CelebrationBurst {
  id: number;
  kind: 'photo' | 'wish' | 'favorite';
  message: string;
  origin?: { x: number; y: number };
}

interface RomanticConfettiProps {
  burst: CelebrationBurst | null;
  intensity?: ConfettiIntensity;
}

type ParticleShape = 'heart' | 'spark' | 'petal' | 'ribbon' | 'leaf';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  maxVy: number;
  size: number;
  rotation: number;
  rotationSpeed: number;
  tilt: number;
  tiltSpeed: number;
  swayPhase: number;
  swaySpeed: number;
  swayAmplitude: number;
  color: string;
  shimmerColor: string;
  glowColor: string;
  shape: ParticleShape;
  alpha: number;
  delayMs: number;
}

const ROMANTIC_COLORS: {
  base: string;
  shimmer: string;
  glow: string;
  shape: ParticleShape;
}[] = [
  { base: '#E6D1A7', shimmer: '#FFF4D6', glow: 'rgba(230, 209, 167, 0.45)', shape: 'ribbon' },
  { base: '#C9A96E', shimmer: '#F3E5AB', glow: 'rgba(201, 169, 110, 0.45)', shape: 'ribbon' },
  { base: '#F5C2CC', shimmer: '#FFE4EA', glow: 'rgba(245, 194, 204, 0.35)', shape: 'petal' },
  { base: '#E899AA', shimmer: '#FAD4DD', glow: 'rgba(232, 153, 170, 0.35)', shape: 'petal' },
  { base: '#FAF5EB', shimmer: '#FFFFFF', glow: 'rgba(255, 255, 255, 0.35)', shape: 'petal' },
  { base: '#74C69D', shimmer: '#B7E4C7', glow: 'rgba(116, 198, 157, 0.35)', shape: 'leaf' },
  { base: '#2D6A4F', shimmer: '#52B788', glow: 'rgba(45, 106, 79, 0.35)', shape: 'leaf' },
];

const GOLDEN_HEART_PALETTE: {
  base: string;
  shimmer: string;
  glow: string;
  shape: ParticleShape;
}[] = [
  { base: '#F59E0B', shimmer: '#FEF3C7', glow: 'rgba(245, 158, 11, 0.65)', shape: 'heart' },
  { base: '#FBBF24', shimmer: '#FFFBEB', glow: 'rgba(251, 191, 36, 0.72)', shape: 'heart' },
  { base: '#D4AF37', shimmer: '#FFF5CC', glow: 'rgba(212, 175, 55, 0.68)', shape: 'heart' },
  { base: '#EAB308', shimmer: '#FEF9C3', glow: 'rgba(234, 179, 8, 0.65)', shape: 'heart' },
  { base: '#C9A96E', shimmer: '#F9ECC9', glow: 'rgba(201, 169, 110, 0.58)', shape: 'heart' },
  { base: '#FDE047', shimmer: '#FFFFFF', glow: 'rgba(253, 224, 71, 0.8)', shape: 'spark' },
  { base: '#FB7185', shimmer: '#FFE4E6', glow: 'rgba(251, 113, 133, 0.5)', shape: 'heart' },
];

function drawHeartPath(ctx: CanvasRenderingContext2D, size: number) {
  const s = size;
  ctx.beginPath();
  ctx.moveTo(0, s * 0.35);
  ctx.bezierCurveTo(s * 0.05, -s * 0.12, -s * 0.68, -s * 0.45, -s * 0.92, -s * 0.04);
  ctx.bezierCurveTo(-s * 1.12, s * 0.32, -s * 0.62, s * 0.78, 0, s * 1.18);
  ctx.bezierCurveTo(s * 0.62, s * 0.78, s * 1.12, s * 0.32, s * 0.92, -s * 0.04);
  ctx.bezierCurveTo(s * 0.68, -s * 0.45, -s * 0.05, -s * 0.12, 0, s * 0.35);
  ctx.closePath();
}

function drawFourPointSpark(ctx: CanvasRenderingContext2D, size: number) {
  const outer = size * 1.05;
  const inner = size * 0.24;
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function RomanticConfetti({
  burst,
  intensity = 'vibrant',
}: RomanticConfettiProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [banner, setBanner] = useState<{
    id: number;
    kind: CelebrationBurst['kind'];
    message: string;
  } | null>(null);
  const [animating, setAnimating] = useState(false);

  useEffect(() => {
    if (!burst || intensity === 'off') {
      setBanner(null);
      setAnimating(false);
      return;
    }

    const isGentle = intensity === 'gentle';
    const isGoldenHeartBurst = burst.kind === 'favorite' || burst.kind === 'wish';
    const durationMs = isGentle
      ? burst.kind === 'wish'
        ? 2800
        : burst.kind === 'favorite'
          ? 2200
          : 2500
      : burst.kind === 'wish'
        ? 3800
        : burst.kind === 'favorite'
          ? 2900
          : 3400;

    setBanner({ id: burst.id, kind: burst.kind, message: burst.message });
    const bannerTimer = window.setTimeout(() => {
      setBanner((curr) => (curr?.id === burst.id ? null : curr));
    }, durationMs);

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
    const particles: Particle[] = [];

    if (isGoldenHeartBurst) {
      const originX =
        burst.origin && Number.isFinite(burst.origin.x)
          ? Math.min(width - 32, Math.max(32, burst.origin.x))
          : width * 0.5;
      const originY =
        burst.origin && Number.isFinite(burst.origin.y)
          ? Math.min(height - 32, Math.max(32, burst.origin.y))
          : burst.kind === 'wish'
            ? height * 0.42
            : height * 0.36;

      // 1. Golden heart fountain from interaction point / focal point
      const radialCount = isGentle
        ? width < 640
          ? 8
          : 12
        : burst.kind === 'wish'
          ? width < 640
            ? 34
            : 48
          : width < 640
            ? 28
            : 40;

      for (let i = 0; i < radialCount; i += 1) {
        const swatch = GOLDEN_HEART_PALETTE[i % GOLDEN_HEART_PALETTE.length];
        const angle =
          -Math.PI / 2 +
          ((i / radialCount) - 0.5) * Math.PI * (isGentle ? 1.15 : 1.45) +
          (Math.random() - 0.5) * 0.35;
        const speed = isGentle
          ? 1.8 + Math.random() * 2.8
          : 3.2 + Math.random() * 6.4;

        particles.push({
          x: originX + (Math.random() - 0.5) * 24,
          y: originY + (Math.random() - 0.5) * 20,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (isGentle ? 0.6 : 1.4),
          gravity: isGentle ? 0.085 + Math.random() * 0.03 : 0.14 + Math.random() * 0.05,
          drag: 0.982,
          maxVy: isGentle ? 2.8 : 5.0,
          size: isGentle
            ? swatch.shape === 'spark'
              ? 4 + Math.random() * 3.5
              : 5.5 + Math.random() * 4.5
            : swatch.shape === 'spark'
              ? 5 + Math.random() * 5
              : 7 + Math.random() * 7.5,
          rotation: (Math.random() - 0.5) * 0.5,
          rotationSpeed: (Math.random() - 0.5) * (isGentle ? 0.03 : 0.05),
          tilt: Math.random() * Math.PI * 2,
          tiltSpeed: (isGentle ? 0.025 : 0.045) + Math.random() * (isGentle ? 0.03 : 0.055),
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.04 + Math.random() * 0.03,
          swayAmplitude: isGentle ? 0.45 : 0.65,
          color: swatch.base,
          shimmerColor: swatch.shimmer,
          glowColor: swatch.glow,
          shape: swatch.shape,
          alpha: isGentle ? 0.8 : 0.98,
          delayMs: (i % 4) * (isGentle ? 45 : 35),
        });
      }

      // 2. Cascading multi-wave golden heart canopy shower
      const cascadeCount = isGentle
        ? width < 640
          ? 14
          : 20
        : burst.kind === 'wish'
          ? width < 640
            ? 56
            : 84
          : width < 640
            ? 42
            : 64;

      for (let i = 0; i < cascadeCount; i += 1) {
        const isWishMixed = burst.kind === 'wish' && i % 6 === 0;
        const swatch = isWishMixed
          ? ROMANTIC_COLORS[i % ROMANTIC_COLORS.length]
          : GOLDEN_HEART_PALETTE[i % GOLDEN_HEART_PALETTE.length];
        const lane = i % 3;
        const startX =
          lane === 0
            ? width * (0.08 + Math.random() * 0.28)
            : lane === 1
              ? width * (0.34 + Math.random() * 0.32)
              : width * (0.64 + Math.random() * 0.28);
        const waveDelay = (i % 4) * (isGentle ? 170 : 140) + Math.random() * 140;

        particles.push({
          x: startX,
          y: -18 - Math.random() * 90,
          vx: (Math.random() - 0.5) * (isGentle ? 1.4 : 2.6),
          vy: (isGentle ? 1.0 : 1.8) + Math.random() * (isGentle ? 1.4 : 2.6),
          gravity: (isGentle ? 0.022 : 0.042) + Math.random() * (isGentle ? 0.014 : 0.025),
          drag: 0.99,
          maxVy: isGentle ? 2.7 : 4.8,
          size: isGentle
            ? swatch.shape === 'heart'
              ? 5.5 + Math.random() * 4.5
              : 4 + Math.random() * 3.5
            : swatch.shape === 'heart'
              ? 6.5 + Math.random() * 7
              : swatch.shape === 'spark'
                ? 4.5 + Math.random() * 4.5
                : 6 + Math.random() * 5,
          rotation: (Math.random() - 0.5) * 0.6,
          rotationSpeed: (Math.random() - 0.5) * (isGentle ? 0.025 : 0.045),
          tilt: Math.random() * Math.PI * 2,
          tiltSpeed: (isGentle ? 0.02 : 0.035) + Math.random() * (isGentle ? 0.03 : 0.055),
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.03 + Math.random() * 0.035,
          swayAmplitude: isGentle ? 0.7 : 1.05,
          color: swatch.base,
          shimmerColor: swatch.shimmer,
          glowColor: swatch.glow,
          shape: swatch.shape,
          alpha: isGentle ? 0.78 : 0.96,
          delayMs: waveDelay,
        });
      }
    } else {
      const count = isGentle ? (width < 640 ? 20 : 30) : width < 640 ? 64 : 96;
      for (let i = 0; i < count; i += 1) {
        const swatch = ROMANTIC_COLORS[i % ROMANTIC_COLORS.length];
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
          vx: (Math.random() - 0.5) * (isGentle ? 2.2 : 4.2),
          vy: (isGentle ? 1.0 : 1.6) + Math.random() * (isGentle ? 1.5 : 2.8),
          gravity: isGentle ? 0.018 : 0.032,
          drag: 0.985,
          maxVy: isGentle ? 2.6 : 4.2,
          size: swatch.shape === 'petal' ? 7 + Math.random() * 6 : 6 + Math.random() * 5,
          rotation: Math.random() * Math.PI * 2,
          rotationSpeed: (Math.random() - 0.5) * (isGentle ? 0.04 : 0.08),
          tilt: Math.random() * Math.PI * 2,
          tiltSpeed: (isGentle ? 0.025 : 0.04) + Math.random() * (isGentle ? 0.035 : 0.06),
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.03 + Math.random() * 0.03,
          swayAmplitude: isGentle ? 0.6 : 0.85,
          color: swatch.base,
          shimmerColor: swatch.shimmer,
          glowColor: swatch.glow,
          shape: swatch.shape,
          alpha: isGentle ? 0.78 : 0.94,
          delayMs: 0,
        });
      }
    }

    const startedAt = performance.now();
    let rafId = 0;

    const drawParticle = (p: Particle) => {
      const flipScale = p.shape === 'heart' ? 0.55 + Math.abs(Math.cos(p.tilt)) * 0.45 : Math.cos(p.tilt);
      const isHighlight = Math.abs(Math.cos(p.tilt)) < 0.42;

      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);

      if (p.shape === 'heart') {
        ctx.scale(flipScale, 1);

        // Soft outer golden aura
        ctx.fillStyle = p.glowColor;
        ctx.save();
        ctx.scale(1.18, 1.18);
        drawHeartPath(ctx, p.size);
        ctx.fill();
        ctx.restore();

        // Main metallic gold heart body
        ctx.fillStyle = isHighlight ? p.shimmerColor : p.color;
        drawHeartPath(ctx, p.size);
        ctx.fill();

        // Crisp specular crescent on upper-left lobe
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.beginPath();
        ctx.ellipse(-p.size * 0.36, -p.size * 0.02, p.size * 0.2, p.size * 0.1, -0.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'spark') {
        const pulse = 0.65 + Math.abs(Math.sin(p.tilt * 1.4)) * 0.55;
        ctx.scale(pulse, pulse);
        ctx.fillStyle = isHighlight ? '#FFFFFF' : p.shimmerColor;
        drawFourPointSpark(ctx, p.size);
        ctx.fill();
      } else {
        ctx.scale(1, flipScale);
        ctx.fillStyle = isHighlight ? p.shimmerColor : p.color;

        if (p.shape === 'petal') {
          const s = p.size;
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.bezierCurveTo(s * 0.95, -s * 0.55, s * 0.85, s * 0.65, 0, s * 0.85);
          ctx.bezierCurveTo(-s * 0.85, s * 0.65, -s * 0.95, -s * 0.55, 0, -s);
          ctx.fill();
        } else if (p.shape === 'leaf') {
          const s = p.size;
          ctx.beginPath();
          ctx.moveTo(0, -s * 1.1);
          ctx.quadraticCurveTo(s * 0.72, 0, 0, s * 1.1);
          ctx.quadraticCurveTo(-s * 0.72, 0, 0, -s * 1.1);
          ctx.fill();
        } else {
          const w = p.size * 1.35;
          const h = p.size * 0.58;
          ctx.beginPath();
          ctx.roundRect(-w / 2, -h / 2, w, h, 2);
          ctx.fill();
        }
      }

      ctx.restore();
    };

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const progress = Math.min(1, elapsed / durationMs);

      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      let aliveCount = 0;
      for (const p of particles) {
        if (elapsed < p.delayMs) {
          aliveCount += 1;
          continue;
        }

        const localProgress = Math.min(
          1,
          (elapsed - p.delayMs) / Math.max(400, durationMs - p.delayMs)
        );

        p.swayPhase += p.swaySpeed;
        p.vx *= p.drag;
        p.vy = Math.min(p.maxVy, p.vy + p.gravity);
        p.x += p.vx + Math.sin(p.swayPhase) * p.swayAmplitude;
        p.y += p.vy;
        p.rotation += p.rotationSpeed;
        p.tilt += p.tiltSpeed;

        if (localProgress > 0.68) {
          p.alpha = Math.max(0, (1 - localProgress) / 0.32);
        }

        if (p.alpha > 0.01 && p.y < height + 60) {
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
  }, [burst, intensity]);

  if (intensity === 'off' || (!animating && !banner)) return null;

  const isHeartBanner = banner?.kind === 'favorite' || banner?.kind === 'wish';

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
          {isHeartBanner ? (
            <Heart className="w-3.5 h-3.5 text-[#FBBF24] fill-[#FBBF24] shrink-0" aria-hidden="true" />
          ) : (
            <Sparkles className="w-3.5 h-3.5 text-[#E6D1A7] shrink-0" aria-hidden="true" />
          )}
          <span>{banner.message}</span>
        </div>
      )}
    </>
  );
}
