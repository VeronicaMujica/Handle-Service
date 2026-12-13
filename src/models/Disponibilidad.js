const { Schema, model } = require('mongoose');

// Franja horaria en la que un prestador puede atender un servicio concreto,
// en una fecha, modalidad y zona determinadas.
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const aMinutos = (hora) => {
  const [h, m] = String(hora).split(':').map(Number);
  return h * 60 + m;
};

const disponibilidadSchema = new Schema(
  {
    prestador: { type: Schema.Types.ObjectId, ref: 'Usuario', required: true },
    servicio: { type: Schema.Types.ObjectId, ref: 'Servicio', required: true },
    // Dia de la franja, guardado a medianoche UTC (solo importa la fecha).
    fecha: { type: Date, required: [true, 'La fecha es obligatoria'] },
    horaInicio: {
      type: String,
      required: [true, 'La hora de inicio es obligatoria'],
      match: [HORA, 'La hora de inicio debe tener formato HH:mm'],
    },
    horaFin: {
      type: String,
      required: [true, 'La hora de fin es obligatoria'],
      match: [HORA, 'La hora de fin debe tener formato HH:mm'],
    },
    modalidad: {
      type: String,
      enum: { values: ['domicilio', 'remoto', 'local'], message: 'Modalidad no valida: {VALUE}' },
      required: [true, 'La modalidad es obligatoria'],
    },
    zona: { type: String, trim: true },
    // disponible -> bloqueada (10 min en Redis) -> confirmada (orden agendada)
    //                   \-> disponible otra vez si el bloqueo expira o se suelta.
    estado: {
      type: String,
      enum: ['disponible', 'bloqueada', 'confirmada', 'cancelada'],
      default: 'disponible',
    },
    // Copia del bloqueo de Redis, para que MongoDB refleje quien la tiene y hasta cuando.
    bloqueo: {
      type: new Schema(
        {
          cliente: { type: Schema.Types.ObjectId, ref: 'Usuario' },
          expiraEn: { type: Date },
        },
        { _id: false }
      ),
      default: undefined,
    },
    orden: { type: Schema.Types.ObjectId, ref: 'Orden', default: null },
    // Datos congelados para mostrar la franja sin consultar otras colecciones.
    snapshot: {
      nombrePrestador: { type: String, trim: true },
      nombreServicio: { type: String, trim: true },
    },
    // Metadatos del formato anidado de colecciones (dia padre y expiracion del lote).
    diaPadre: { type: Schema.Types.ObjectId, ref: 'Disponibilidad' },
    creadoEn: { type: Date },
    actualizadoEn: { type: Date },
    expiraEn: { type: Date },
  },
  {
    timestamps: true,
    collection: 'disponibilidades',
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

disponibilidadSchema.pre('validate', function () {
  if (this.horaInicio && this.horaFin && HORA.test(this.horaInicio) && HORA.test(this.horaFin)) {
    if (aMinutos(this.horaFin) <= aMinutos(this.horaInicio)) {
      this.invalidate('horaFin', 'La hora de fin debe ser posterior a la hora de inicio');
    }
  }
  if (this.modalidad !== 'remoto' && !this.zona) {
    this.invalidate('zona', 'La zona es obligatoria para modalidades presenciales');
  }
});

disponibilidadSchema.index({ prestador: 1, fecha: 1, horaInicio: 1 });
disponibilidadSchema.index({ servicio: 1, fecha: 1, modalidad: 1, zona: 1 });
disponibilidadSchema.index({ estado: 1, 'bloqueo.expiraEn': 1 });

module.exports = model('Disponibilidad', disponibilidadSchema);
module.exports.aMinutos = aMinutos;
module.exports.HORA = HORA;
