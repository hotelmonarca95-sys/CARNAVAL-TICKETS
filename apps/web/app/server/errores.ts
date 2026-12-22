// Errores con código estable. El código es para la app; el mensaje, para la persona.
export class ErrorApi extends Error {
  constructor(
    public status: number,
    public codigo: string,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

// Códigos que lanzan las funciones de la base de datos -> respuesta HTTP.
const TABLA: Record<string, [number, string]> = {
  NO_AUTENTICADO: [401, "Inicia sesión para continuar."],
  NO_AUTORIZADO: [403, "No tienes permiso para hacer esto."],
  CANTIDAD_INVALIDA: [400, "Puedes comprar entre 1 y 10 asientos por vez."],
  ASIENTOS_REPETIDOS: [400, "Hay asientos repetidos en el pedido."],
  DATOS_INVALIDOS: [400, "Los datos enviados no son válidos."],
  ZONAS_INCOMPLETAS: [400, "Las zonas tienen que cubrir todos los asientos de la gradería, cada uno una sola vez."],
  FASE_NO_ENCONTRADA: [404, "No encontramos esa fase de venta."],
  ASIENTO_NO_ENCONTRADO: [404, "No encontramos ese asiento."],
  DUENO_SIN_CUENTA: [409, "Esa persona todavía no registró la cuenta bancaria donde recibe sus pagos."],
  CUENTA_SIN_VERIFICAR: [409, "La cuenta bancaria del dueño no está verificada. Confírmala por llamada y márcala como verificada."],
  CUENTA_CAMBIO: [409, "La cuenta bancaria del dueño cambió después de preparar la liquidación. Anúlala y vuelve a prepararla."],
  SIN_CONDICIONES: [409, "Falta fijar la comisión y la retención de esa gradería."],
  GRADERIA_SIN_DUENO: [409, "Esa gradería no tiene un dueño asignado."],
  NADA_QUE_LIQUIDAR: [409, "No hay nada para liquidar en esa gradería."],
  LIQUIDACION_ABIERTA: [409, "Esa gradería ya tiene una liquidación preparada o aprobada sin terminar."],
  LIQUIDACION_NO_ENCONTRADA: [404, "No encontramos esa liquidación."],
  LIQUIDACION_NO_EDITABLE: [409, "Esa liquidación ya no se puede cambiar en ese paso."],
  DOBLE_FIRMA: [409, "Quien preparó la liquidación no puede aprobarla: tiene que hacerlo otra persona."],
  RESERVA_YA_USADA: [409, "Ese asiento ya lo reservaste una vez para este evento; no se puede volver a reservar."],
  PRECIO_FUERA_DE_RANGO: [400, "El precio de reventa no puede superar lo que costó la entrada."],
  DUENO_NO_VALIDO: [400, "Ese usuario no es dueño de gradería."],
  ASIENTO_NO_DISPONIBLE: [409, "Uno de los asientos ya no está disponible. Elige de nuevo."],
  YA_TIENE_ORDEN_PENDIENTE: [409, "Ya tienes una compra en curso. Termínala o cancélala primero."],
  ORDEN_NO_CANCELABLE: [409, "Esa compra ya no se puede cancelar."],
  ENTRADA_YA_USADA: [409, "Esa entrada ya fue usada."],
  YA_ESTA_EN_REVENTA: [409, "Esa entrada ya está publicada en reventa."],
  ORDEN_NO_ENCONTRADA: [404, "No encontramos esa compra."],
  ENTRADA_NO_ENCONTRADA: [404, "No encontramos esa entrada."],
  REVENTA_NO_ENCONTRADA: [404, "No encontramos esa publicación."],
  GRADERIA_NO_ENCONTRADA: [404, "No encontramos esa gradería."],
  USUARIO_NO_ENCONTRADO: [404, "No encontramos ese usuario."],
  ORDEN_VENCIDA: [409, "El tiempo para pagar se acabó. Elige tus asientos de nuevo."],
  REVENTA_NO_DISPONIBLE: [409, "Esa entrada ya no está disponible."],
  REVENTA_APARTADA: [409, "Otra persona está pagando esa entrada ahora. Intenta en unos minutos."],
  ES_TU_PROPIA_REVENTA: [409, "No puedes comprar tu propia entrada."],
  COBRO_NO_ENCONTRADO: [404, "No encontramos ese pago."],
};

export function aErrorApi(e: unknown): ErrorApi {
  if (e instanceof ErrorApi) return e;
  const mensaje = e instanceof Error ? e.message : "";
  const conocido = TABLA[mensaje];
  if (conocido) return new ErrorApi(conocido[0], mensaje, conocido[1]);
  // Cualquier otra cosa es un fallo nuestro: no se filtra el detalle al navegador.
  return new ErrorApi(500, "ERROR_INTERNO", "Algo falló de nuestro lado. Intenta de nuevo en un momento.");
}
