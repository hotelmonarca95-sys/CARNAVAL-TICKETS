export type UserRole = 'admin' | 'cliente' | 'duenioGrad';

export interface User {
  id: string;
  usuario: string;
  email: string;
  name: string;
  numeroCelular: string;
  cuentaBanco?: string;
  role: UserRole;
}

// Error que devuelve el servidor: `codigo` es estable (para la app) y
// `message` viene listo para mostrarse a la persona.
export class ApiError extends Error {
  constructor(
    public status: number,
    public codigo: string,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

// Única puerta de la app hacia el servidor (/api/...). La sesión viaja en una
// cookie HttpOnly que el navegador adjunta solo: el código de la página nunca
// ve ni guarda el token.
export async function api<T>(metodo: 'GET' | 'POST' | 'PUT' | 'DELETE', ruta: string, cuerpo?: unknown): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(ruta, {
      method: metodo,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: cuerpo === undefined ? undefined : { 'content-type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
  } catch {
    throw new ApiError(0, 'SIN_CONEXION', 'No hay conexión. Revisa tu internet e intenta de nuevo.');
  }
  let json: unknown = null;
  try {
    json = await respuesta.json();
  } catch {
    // respuesta sin cuerpo
  }
  if (!respuesta.ok) {
    const error = (json as { error?: { codigo?: string; mensaje?: string } } | null)?.error;
    throw new ApiError(
      respuesta.status,
      error?.codigo ?? 'ERROR',
      error?.mensaje ?? 'Algo falló. Intenta de nuevo en un momento.',
    );
  }
  return json as T;
}

type UsuarioServidor = {
  id: string;
  usuario: string;
  email: string;
  nombre: string;
  celular: string | null;
  rol: UserRole;
};

function aUser(u: UsuarioServidor): User {
  return { id: u.id, usuario: u.usuario, email: u.email, name: u.nombre, numeroCelular: u.celular ?? '', role: u.rol };
}

// Copia del usuario para pintar rápido el encabezado. NO da ningún permiso:
// cada operación la autoriza el servidor con la cookie de sesión, así que
// editar este valor a mano no sirve para hacerse pasar por otro.
const CLAVE_USUARIO = 'tickest_user';

function recordar(user: User | null): User | null {
  if (typeof window === 'undefined') return user;
  try {
    const anterior = localStorage.getItem(CLAVE_USUARIO);
    const nuevo = user ? JSON.stringify(user) : null;
    if (nuevo === null) localStorage.removeItem(CLAVE_USUARIO);
    else localStorage.setItem(CLAVE_USUARIO, nuevo);
    if (anterior !== nuevo) window.dispatchEvent(new Event('auth-change'));
  } catch {
    // navegador sin almacenamiento: la sesión igual funciona por cookie
  }
  return user;
}

export function getCurrentUser(): User | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(CLAVE_USUARIO);
    return saved ? (JSON.parse(saved) as User) : null;
  } catch {
    return null;
  }
}

// Pregunta al servidor quién es el usuario de esta sesión (o null).
export async function cargarSesion(): Promise<User | null> {
  const { usuario } = await api<{ usuario: UsuarioServidor | null }>('GET', '/api/auth/yo');
  return recordar(usuario ? aUser(usuario) : null);
}

export async function login(identificador: string, password: string): Promise<User> {
  const { usuario } = await api<{ usuario: UsuarioServidor }>('POST', '/api/auth/login', {
    identificador: identificador.trim(),
    password,
  });
  return recordar(aUser(usuario))!;
}

export async function registrar(datos: { nombre: string; email: string; password: string; celular?: string }): Promise<User> {
  const email = datos.email.trim().toLowerCase();
  // El nombre de usuario se arma del correo; se puede entrar con cualquiera de los dos.
  const base = (email.split('@')[0] ?? '').replace(/[^a-z0-9._-]/g, '').slice(0, 22) || 'usuario';
  const sufijo = Math.random().toString(36).slice(2, 6);
  const { usuario } = await api<{ usuario: UsuarioServidor }>('POST', '/api/auth/registro', {
    nombre: datos.nombre.trim(),
    usuario: `${base}-${sufijo}`,
    email,
    password: datos.password,
    ...(datos.celular?.trim() ? { celular: datos.celular.trim() } : {}),
  });
  return recordar(aUser(usuario))!;
}

// Ingreso con Google: el token se envía al servidor, que comprueba su firma.
export async function loginWithGoogleCredential(idToken: string): Promise<User> {
  const { usuario } = await api<{ usuario: UsuarioServidor }>('POST', '/api/auth/google', { credential: idToken });
  return recordar(aUser(usuario))!;
}

export async function logout(): Promise<void> {
  try {
    await api('POST', '/api/auth/logout');
  } finally {
    recordar(null);
  }
}

export function getRedirectForUser(user: User, fallbackUrl?: string | null): string {
  if (user.role === 'admin') {
    return '/dashboard';
  }
  if (user.role === 'duenioGrad') {
    return '/panel-graderia';
  }
  // Solo rutas internas: evita que un enlace armado mande a otro sitio tras ingresar.
  const interna = fallbackUrl && fallbackUrl.startsWith('/') && !fallbackUrl.startsWith('//') && !fallbackUrl.includes('\\');
  return interna ? fallbackUrl! : '/graderias';
}

// Para páginas que necesitan sesión. Devuelve el usuario si puede estar ahí;
// si no hay sesión lo lleva a /login (y vuelve después), y si su rol no
// corresponde lo lleva a su propia página de inicio. En esos casos devuelve null.
export async function requerirSesion(roles?: UserRole[]): Promise<User | null> {
  let user: User | null = null;
  try {
    user = await cargarSesion();
  } catch {
    user = null;
  }
  if (!user) {
    const actual = window.location.pathname + window.location.search;
    window.location.assign(`/login?redirect=${encodeURIComponent(actual)}`);
    return null;
  }
  if (roles && !roles.includes(user.role)) {
    window.location.assign(getRedirectForUser(user));
    return null;
  }
  return user;
}
