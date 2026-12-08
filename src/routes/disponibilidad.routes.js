const { Router } = require('express');
const ctrl = require('../controllers/disponibilidad.controller');
const { autenticar, autenticarOpcional, autorizar } = require('../middlewares/autenticacion');

const router = Router();

router.get('/', autenticarOpcional, ctrl.listar);
router.get('/libres', autenticarOpcional, ctrl.libres);
router.get('/:id', autenticarOpcional, ctrl.obtener);
router.post('/', autenticar, autorizar('prestador', 'admin'), ctrl.registrar);
router.delete('/:id', autenticar, autorizar('prestador', 'admin'), ctrl.cancelar);

// Bloqueo temporal de 10 minutos mientras el cliente confirma (Redis con TTL).
router.get('/:id/bloqueo', autenticarOpcional, ctrl.consultarBloqueo);
router.post('/:id/bloqueo', autenticar, autorizar('cliente', 'admin'), ctrl.bloquear);
router.delete('/:id/bloqueo', autenticar, ctrl.liberarBloqueo);

module.exports = router;
