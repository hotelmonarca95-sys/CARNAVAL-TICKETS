"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

// Dibuja un código QR dentro del propio navegador. Antes la imagen se pedía a
// un servicio externo pasándole el contenido del QR en la dirección; con
// entradas reales eso equivaldría a entregarle a un tercero cada entrada.
export default function QRImagen({
  datos,
  size,
  alt,
  className,
}: {
  datos: string;
  size: number;
  alt: string;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    QRCode.toDataURL(datos, { width: size * 2, margin: 2, errorCorrectionLevel: "M" })
      .then((url) => {
        if (vigente) setSrc(url);
      })
      .catch(() => {
        if (vigente) setSrc(null);
      });
    return () => {
      vigente = false;
    };
  }, [datos, size]);

  if (!src) {
    return <div className={className} style={{ width: size, height: size }} role="img" aria-label={alt} />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} width={size} height={size} />;
}
