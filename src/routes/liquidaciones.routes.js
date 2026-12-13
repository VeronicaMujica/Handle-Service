const { Router } = require('express');
const ctrl = require('../controllers/liquidaciones.controller');
const { autenticar, autorizar } = require('../middlewares/autenticacion');

const router = Router();

router.use(autenticar);

router.get('/', ctrl.listar);
router.post('/', autorizar('prestador', 'admin'), ctrl.crear);
router.get('/:id', ctrl.obtener);

module.exports = router;
