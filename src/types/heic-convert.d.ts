declare module 'heic-convert' {
  export interface HeicConvertOptions {
    buffer: ArrayBuffer | Uint8Array | Buffer;
    format: 'JPEG' | 'PNG';
    quality?: number;
  }

  export default function heicConvert(options: HeicConvertOptions): Promise<Uint8Array | Buffer>;
}
