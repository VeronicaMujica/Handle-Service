const { Schema, model } = require('mongoose');

// Liquidacion de pagos a un prestador en un periodo (nueva coleccion en el formato de colecciones).
const lineaSchema = new Schema(
  {
    orden: { type: Schema.Types.ObjectId, ref: 'Orden' },
    servicio: { type: String, trim: true },
    fechaPago: { type: Date },
    valorTotal: { type: Number, min: 0 },
    comision: { type: Number, min: 0 },
    reembolso: { type: Number, min: 0 },
    neto: { type: Number, min: 0 },
  },
  { _id: false }
);

const liquidacionSchema = new Schema(
  {
    prestador: { type: Schema.Types.ObjectId, ref: 'Usuario', required: true },
    nombrePrestador: { type: String, trim: true },
    periodo: {
      desde: { type: Date, required: true },
      hasta: { type: Date, required: true },
    },
    lineas: { type: [lineaSchema], default: [] },
    totales: {
      ordenes: { type: Number, min: 0, default: 0 },
      bruto: { type: Number, min: 0, default: 0 },
      comision: { type: Number, min: 0, default: 0 },
      reembolsos: { type: Number, min: 0, default: 0 },
      neto: { type: Number, min: 0, default: 0 },
    },
    estado: { type: String, enum: ['pendiente', 'pagada', 'cancelada'], default: 'pendiente' },
    generadaEn: { type: Date },
    pagadaEn: { type: Date },
  },
  { timestamps: true, collection: 'liquidaciones', toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

liquidacionSchema.index({ prestador: 1, 'periodo.desde': 1, 'periodo.hasta': 1 });
liquidacionSchema.index({ estado: 1 });

module.exports = model('Liquidacion', liquidacionSchema);
