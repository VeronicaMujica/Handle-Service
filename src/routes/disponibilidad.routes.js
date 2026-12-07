const { Router } = require('express');
const ctrl = require('../controllers/disponibilidad.controller');
const { autenticar, autorizar } = require('../middlewares/autenticacion');

const router = Router();

router.get('/', ctrl.listar);
router.get('/:id', ctrl.obtener);
router.post('/', autenticar, autorizar('prestador', 'admin'), ctrl.registrar);
router.delete('/:id', autenticar, autorizar('prestador', 'admin'), ctrl.cancelar);

module.exports = router;
