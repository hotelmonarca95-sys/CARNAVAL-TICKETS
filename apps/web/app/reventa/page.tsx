"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { cargarSesion, type User } from "@repo/auth";
import MotionLink from "../components/anime/MotionLink";
import { listarReventasActivas, comprarReventa, iniciarPagoReventa, type ReventaPublicada } from "../lib/reventa/reventa";
import { estadoPago, type CobroQR } from "../lib/compra/compra";
import type { Reventa } from "../../../../packages/types/reventa";
import { nombreEvento } from "../../../../packages/types/evento";

export default function ReventaPage() {
  const [user, setUser] = useState<User | null>(null);
  const [reventas, setReventas] = useState<ReventaPublicada[]>([]);
  const [checked, setChecked] = useState(false);
  const [seleccionada, setSeleccionada] = useState<ReventaPublicada | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cobro, setCobro] = useState<CobroQR | null>(null);
  const [comprando, setComprando] = useState(false);

  useEffect(() => {
    let vigente = true;
    // El mercado se puede mirar sin cuenta; para comprar hay que ingresar.
    // Primero se confirma la sesión para que el servidor marque cuáles
    // publicaciones son del propio usuario.
    (async () => {
      const currentUser = await cargarSesion().catch(() => null);
      const lista = await listarReventasActivas().catch(() => null);
      if (!vigente) return;
      setUser(currentUser);
      if (lista) setReventas(lista);
      else setAviso("No pudimos cargar el mercado de reventa. Intenta de nuevo en un momento.");
      setChecked(true);
    })();
    return () => {
      vigente = false;
    };
  }, []);

  function abrirCompra(reventa: ReventaPublicada) {
    if (reventa.mia) return;
    if (!user) {
      window.location.assign(`/login?redirect=${encodeURIComponent("/reventa")}`);
      return;
    }
    setAviso(null);
    setSeleccionada(reventa);
  }

  function cerrarCompra() {
    setSeleccionada(null);
    setCobro(null);
  }

  async function terminar(mensaje: string) {
    setAviso(mensaje);
    cerrarCompra();
    setReventas(await listarReventasActivas().catch(() => reventas));
    setComprando(false);
  }

  async function confirmarCompra() {
    if (!user || !seleccionada) return;
    setComprando(true);
    try {
      // El servidor aparta la entrada 10 minutos para esta persona y pide el QR al banco.
      const nuevo = await iniciarPagoReventa(seleccionada.id);
      if (nuevo.modo === "baneco") {
        setCobro(nuevo);
        setComprando(false);
        return;
      }
      // Modo de prueba sin banco: pago simulado.
      await comprarReventa(seleccionada.id);
      await terminar("¡Listo! La entrada ya es tuya: la encontrás en Mis entradas con su nuevo código QR.");
    } catch (e) {
      await terminar(e instanceof Error ? e.message : "No se pudo completar la compra.");
    }
  }

  // Con el QR en pantalla, se pregunta cada 3 s si ya se pagó (el servidor consulta al banco).
  useEffect(() => {
    if (!cobro) return;
    let vigente = true;
    const reloj = window.setInterval(async () => {
      try {
        const estado = await estadoPago(cobro.cobroId);
        if (!vigente || estado === "creado") return;
        vigente = false;
        window.clearInterval(reloj);
        if (estado === "pagado") {
          await terminar("¡Listo! La entrada ya es tuya: la encontrás en Mis entradas con su nuevo código QR.");
        } else if (estado === "reembolsar") {
          await terminar("Recibimos tu pago, pero la entrada ya no estaba disponible. Te devolveremos el dinero; escríbenos si no lo recibes.");
        } else {
          await terminar("El tiempo para pagar se acabó. La entrada volvió al mercado.");
        }
      } catch {
        // sin conexión por un momento: se reintenta
      }
    }, 3000);
    return () => {
      vigente = false;
      window.clearInterval(reloj);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cobro]);

  if (!checked)
    return (
      <main className="mx-auto flex min-h-[60vh] max-w-3xl items-center justify-center px-6">
        <p className="text-ink-muted">Cargando…</p>
      </main>
    );

  return (
    <main className="mx-auto max-w-6xl px-6 py-12">
      <div className="rounded-[28px] bg-brand-900 px-6 py-10 text-white sm:px-10">
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-gold-500">
          Mercado entre asistentes
        </p>
        <div className="mt-3 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-5xl uppercase sm:text-6xl">
              Reventa de asientos
            </h1>
            <p className="mt-3 max-w-2xl text-white/75">
              Encuentra entradas disponibles de otros asistentes para el
              Carnaval de Oruro.
            </p>
          </div>
          <MotionLink
            href="/misAsientos"
            className="rounded-full bg-white px-5 py-3 text-center text-sm font-bold text-brand-900"
          >
            Mis entradas
          </MotionLink>
        </div>
      </div>

      {aviso && (
        <p className="mt-6 rounded-[16px] border border-brand-200 bg-brand-50 px-5 py-3 text-sm font-semibold text-brand-900">
          {aviso}
        </p>
      )}

      {reventas.length === 0 ? (
        <div className="mt-8 rounded-[20px] border border-brand-100 p-10 text-center shadow-sm">
          <p className="text-ink-muted">
            No hay asientos en reventa por ahora.
          </p>
          <Link
            href="/misAsientos"
            className="mt-4 inline-block font-semibold text-brand-600 hover:underline"
          >
            Publicar una entrada
          </Link>
        </div>
      ) : (
        <div className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {reventas.map((reventa) => (
            <TarjetaReventa
              key={reventa.id}
              reventa={reventa}
              esPropia={reventa.mia}
              onBuy={() => abrirCompra(reventa)}
            />
          ))}
        </div>
      )}
      {seleccionada && (
        <ConfirmacionCompra
          reventa={seleccionada}
          loading={comprando}
          cobro={cobro}
          onClose={cerrarCompra}
          onConfirm={confirmarCompra}
        />
      )}
    </main>
  );
}

function TarjetaReventa({
  reventa,
  esPropia,
  onBuy,
}: {
  reventa: Reventa;
  esPropia: boolean;
  onBuy: () => void;
}) {
  return (
    <motion.article
      whileHover={{ y: -6 }}
      transition={{ type: "spring", stiffness: 300, damping: 24 }}
      className="overflow-hidden rounded-[22px] border border-brand-200 bg-white shadow-sm transition-shadow duration-300 hover:shadow-lg"
    >
      <div className="h-2 bg-brand-600" />
      <div className="p-5">
        <p className="text-xs font-bold uppercase tracking-wider text-brand-600">
          {nombreEvento(reventa.eventoId)}
        </p>
        <p className="mt-1 text-xs font-bold uppercase tracking-wider text-ink-faint">
          {reventa.zonaNombre}
        </p>
        <h2 className="mt-2 min-h-12 text-lg font-bold leading-snug text-brand-900">
          {reventa.graderiaNombre}
        </h2>
        <p className="mt-2 min-h-10 text-sm text-ink-muted">
          {reventa.graderiaUbicacion}
        </p>
        <div className="mt-5 flex items-center justify-between rounded-xl bg-brand-100 px-4 py-3">
          <div>
            <p className="text-xs text-ink-subtle">Ubicación</p>
            <p className="font-bold text-brand-900">
              Fila {reventa.asientoFila} · N° {reventa.asientoNumero}
            </p>
          </div>
          <span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold text-brand-600">
            Disponible
          </span>
        </div>
        <div className="mt-5 space-y-1 text-sm">
          <div className="flex justify-between text-ink-muted">
            <span>Precio original</span>
            <span>Bs {reventa.precioOriginal.toFixed(2)}</span>
          </div>
          <div className="flex justify-between border-t border-brand-200 pt-3 text-base font-extrabold text-brand-900">
            <span>Total</span>
            <span>Bs {reventa.precio.toFixed(2)}</span>
          </div>
        </div>
        <motion.button
          onClick={onBuy}
          disabled={esPropia}
          whileHover={esPropia ? undefined : { y: -2 }}
          whileTap={esPropia ? undefined : { scale: 0.97 }}
          transition={{ type: "spring", stiffness: 400, damping: 22 }}
          className="mt-5 w-full rounded-full bg-brand-600 py-3 text-sm font-bold text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-gray-300"
        >
          {esPropia ? "Esta entrada es tuya" : "Comprar entrada"}
        </motion.button>
      </div>
    </motion.article>
  );
}

function ConfirmacionCompra({
  reventa,
  loading,
  onClose,
  onConfirm,
  cobro,
}: {
  reventa: Reventa;
  loading: boolean;
  onClose: () => void;
  onConfirm: () => void;
  cobro: CobroQR | null;
}) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end bg-black/50 p-4 sm:items-center sm:justify-center"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-[24px] bg-white p-6 shadow-2xl">
        <p className="text-xs font-bold uppercase tracking-widest text-brand-600">
          {cobro ? "Paga con QR" : "Confirmar compra"}
        </p>
        <h2 className="mt-2 text-xl font-extrabold text-brand-900">
          Fila {reventa.asientoFila} · Asiento {reventa.asientoNumero}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{reventa.graderiaNombre}</p>
        <p className="mt-1 text-xs font-semibold text-brand-600">{nombreEvento(reventa.eventoId)}</p>
        <div className="mt-6 rounded-xl bg-brand-100 p-4 text-sm">
          <div className="flex justify-between">
            <span>Entrada</span>
            <strong>Bs {reventa.precio.toFixed(2)}</strong>
          </div>
          <div className="mt-3 flex justify-between border-t border-brand-200 pt-3 text-base font-extrabold text-brand-900">
            <span>Total</span>
            <span>Bs {reventa.precio.toFixed(2)}</span>
          </div>
        </div>
        {cobro?.qrImagen ? (
          <div className="mt-5 flex flex-col items-center gap-3 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/png;base64,${cobro.qrImagen}`}
              alt="Código QR de pago"
              className="rounded-2xl border border-brand-100"
              width={200}
              height={200}
            />
            <a
              href={`data:image/png;base64,${cobro.qrImagen}`}
              download="pago-reventa-carnaval-tickets.png"
              className="text-[13px] font-semibold text-brand-600 underline underline-offset-2"
            >
              Guardar QR para pagar desde este celular
            </a>
            <p className="flex items-center gap-2 text-xs text-ink-muted">
              <span className="h-2 w-2 animate-pulse rounded-full bg-brand-600" />
              Apartada para ti hasta las{" "}
              {new Date(cobro.venceEn).toLocaleTimeString("es-BO", { hour: "2-digit", minute: "2-digit" })} · Esperando tu pago…
            </p>
          </div>
        ) : (
        <p className="mt-4 text-xs leading-relaxed text-ink-subtle">
          Al confirmar, la entrada pasa a “Mis entradas” con un código QR
          nuevo. El código del vendedor deja de servir.
        </p>
        )}
        <div className="mt-6 flex gap-3">
          <button
            onClick={onClose}
            disabled={loading}
            className="flex-1 rounded-full border border-brand-300 py-3 font-semibold text-ink-muted"
          >
            {cobro ? "Cerrar" : "Cancelar"}
          </button>
          {!cobro && (
          <motion.button
            onClick={onConfirm}
            disabled={loading}
            whileHover={loading ? undefined : { y: -2 }}
            whileTap={loading ? undefined : { scale: 0.97 }}
            transition={{ type: "spring", stiffness: 400, damping: 22 }}
            className="flex-1 rounded-full bg-brand-600 py-3 font-semibold text-white transition-colors hover:bg-brand-700 disabled:opacity-60"
          >
            {loading ? "Procesando…" : "Confirmar compra"}
          </motion.button>
          )}
        </div>
      </div>
    </div>
  );
}
