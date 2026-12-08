const { Router } = require('express');
const ctrl = require('../controllers/usuarios.controller');
const { autenticar, autorizar } = require('../middlewares/autenticacion');

const router = Router();

router.post('/', autenticar, autorizar('admin'), ctrl.crear);
// Datos personales: solo con sesión. El admin ve a todos; los demás, solo su propia cuenta.
router.get('/', autenticar, ctrl.listar);
router.get('/:id', autenticar, ctrl.obtener);
router.put('/:id', autenticar, ctrl.actualizar);
router.delete('/:id', autenticar, ctrl.eliminar);

module.exports = router;
