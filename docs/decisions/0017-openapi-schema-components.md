# ADR 0017: OpenAPI Schema Components & `$ref`

## Status
Accepted

## Context
Sampai 2.2.0, `@tsnx/openapi` menulis setiap schema secara inline. Akibatnya:
- DTO yang sama diduplikasi di setiap request body, response, dan parameter yang memakainya, sehingga dokumen membengkak dan code generator klien (NSwag, openapi-generator, orval) menghasilkan tipe duplikat seperti `CreateUserRequest`, `CreateUserResponse`, dan seterusnya untuk bentuk yang sama.
- Schema rekursif (tree, komentar bersarang) tidak bisa dinyatakan sama sekali.
- `PROBLEM_DETAILS_SCHEMA` diulang di setiap response 4xx/401/403.

ASP.NET Core (`Microsoft.AspNetCore.OpenApi` dan Swashbuckle) memakai identitas `System.Type` sebagai kunci schema: setiap tipe kompleks menjadi `components.schemas.<NamaTipe>` dan setiap pemakaiannya ditulis sebagai `$ref`. TypeScript tidak memiliki nama tipe di runtime, dan descriptor TSNX adalah objek biasa, sehingga identitas dan nama harus dinyatakan secara eksplisit.

## Decision

### 1. `named(name, schema)` dan `lazy(() => schema)` di `@tsnx/web`
- `named()` membungkus schema dengan nama komponen yang stabil (`/^[A-Za-z0-9._-]+$/`, sesuai aturan kunci `components` di OpenAPI). Binding memperlakukannya persis seperti schema di dalamnya; tidak ada aturan validasi baru.
- `lazy<T>(() => schema)` menunda resolusi agar schema bisa merujuk dirinya sendiri. Tipe output diberikan lewat parameter generic karena TypeScript tidak bisa menyimpulkan tipe dari initializer yang sirkular.
- Kedua wrapper berada di dalam batas [TYPE_DESCRIPTOR_SCOPE](../TYPE_DESCRIPTOR_SCOPE.md): wrapper ini tidak menambah validasi.

### 2. Registry per dokumen (`OpenApiSchemaRegistry`)
- Kunci komponen adalah **identitas objek `named()`** (padanan `Type` di .NET). Pemakaian ulang nilai yang sama menghasilkan `$ref` yang sama.
- Komponen diisi placeholder sebelum dibangun, sehingga rekursi berhenti di `$ref` ke dirinya sendiri.
- Dua objek `named()` yang berbeda dengan nama sama menyebabkan error saat generate. TSNX tidak menambahkan akhiran angka secara diam-diam, karena nama komponen adalah kontrak publik bagi klien.
- Schema di `options.components.schemas` dari aplikasi didahulukan atas schema hasil generate dengan nama yang sama.
- Schema tanpa `named()` tetap inline, jadi dokumen lama tidak berubah (kecuali `ProblemDetails`, lihat poin 4).

### 3. `schemaReferenceId`
Padanan `OpenApiOptions.CreateSchemaReferenceId`: mengembalikan nama lain, `undefined` untuk nama bawaan, atau `null` untuk inline. Schema rekursif yang di-inline menyebabkan error.

### 4. `ProblemDetails` sebagai komponen
Semua response problem (`producesProblem()`, 401/403 otomatis) merujuk `#/components/schemas/ProblemDetails`.

### 5. Dokumentasi request body per endpoint
`.withOpenApiDocs()` bersifat spesifik per endpoint. Saat path dokumentasi melewati `$ref`, komponen yang dirujuk disalin ke operasi tersebut sepanjang path itu saja (copy-on-write), sehingga komponen bersama tidak tercemar contoh atau enum milik satu endpoint.

### 6. Varian `discriminatedUnion()` bernama
Varian boleh dibungkus `named()`. Varian bernama ditulis sebagai `$ref` di `oneOf` dan setiap nilai discriminator-nya (literal atau setiap nilai enum) dimasukkan ke `discriminator.mapping`. Varian tanpa nama tetap inline dengan `title` seperti sebelumnya. `named()` pada varian hanya boleh membungkus object schema biasa.

### 7. Schema adapter
`OpenApiSchemaAdapter` menerima argumen kedua `context` dengan `registerSchema(name, schema, owner)` dan `convert(schema)`, sehingga adapter untuk Zod dan library sejenis bisa menghasilkan komponen dan `$ref`. Perubahan ini kompatibel karena adapter lama mengabaikan argumen kedua.

## Consequences
- Dokumen lebih kecil dan klien hasil generate memiliki satu tipe per DTO.
- Schema rekursif kini didukung untuk binding dan OpenAPI.
- `ProblemDetails` berubah dari inline menjadi `$ref`. Isi schema-nya sama, tetapi alat yang membaca response 4xx secara literal perlu mengikuti `$ref`.
- `convertToJsonSchema(schema)` tanpa registry tetap menghasilkan schema inline dan menolak schema rekursif.

## Not in scope (follow-up)
- Membaca JSON Schema dan nama komponen dari library eksternal tanpa adapter, lewat `StandardJSONSchemaV1` (`~standard.jsonSchema`) dari `@standard-schema/spec`, termasuk memindahkan `$defs` (misalnya dari Zod `.meta({ id })`) ke `components.schemas`. Saat ini dilakukan lewat `context.registerSchema()` di adapter.
