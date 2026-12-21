// Crea (o actualiza) un usuario con un rol dado. Sirve para el primer administrador
// y para dar de alta dueños de gradería, porque el registro público solo crea clientes.
// Uso, desde apps/web:
//   DATABASE_URL=... CT_PASSWORD='una-clave-larga' node db/crear-usuario.mjs admin admin@midominio.com "Nombre" admin
// Roles: cliente | duenioGrad | admin. La contraseña se lee de CT_PASSWORD para que no quede en el historial.
import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const [usuario, email, nombre, rol] = process.argv.slice(2);
const password = process.env.CT_PASSWORD ?? "";
if (!usuario || !email || !nombre || !["cliente", "duenioGrad", "admin"].includes(rol) || password.length < 10) {
  console.error('Uso: CT_PASSWORD=<10+ caracteres> node db/crear-usuario.mjs <usuario> <email> "<nombre>" <cliente|duenioGrad|admin>');
  process.exit(1);
}
const sal = randomBytes(16);
const h = await promisify(scrypt)(password, sal, 64, { N: 16384, r: 8, p: 1 });
const hash = `scrypt$16384$8$1$${sal.toString("base64")}$${h.toString("base64")}`;

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows } = await db.query(
  `insert into usuarios (usuario, email, nombre, rol, password_hash) values ($1, $2, $3, $4, $5)
   on conflict (usuario) do update set email = excluded.email, nombre = excluded.nombre, rol = excluded.rol, password_hash = excluded.password_hash
   returning id, usuario, rol`,
  [usuario.toLowerCase(), email.toLowerCase(), nombre, rol, hash],
);
await db.query("insert into auditoria (accion, detalle) values ('usuario_creado_por_script', $1)", [JSON.stringify({ usuario: rows[0].usuario, rol })]);
console.log("Listo:", rows[0]);
await db.end();
