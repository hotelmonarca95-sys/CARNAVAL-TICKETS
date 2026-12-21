"use client";

import { useEffect } from "react";
import { cargarSesion } from "@repo/auth";

// Al abrir la app se le pregunta al servidor quién es el usuario (cookie de
// sesión). También borra los datos de prueba que la versión de demostración
// dejaba en el navegador: las compras y reventas ahora viven en el servidor.
export default function DemoBootstrap() {
  useEffect(() => {
    try {
      for (const clave of ["tickest_compras", "tickest_reventas", "tickest_demo_role", "tickest_demo_seed_v1"]) {
        localStorage.removeItem(clave);
      }
    } catch {
      // sin almacenamiento disponible
    }
    cargarSesion().catch(() => {});
  }, []);

  return null;
}
