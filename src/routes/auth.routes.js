const { Router } = require('express');
const ctrl = require('../controllers/auth.controller');
const { autenticar, autorizar } = require('../middlewares/autenticacion');

const router = Router();

router.post('/registro', ctrl.registrar);
router.post('/login', ctrl.login);
router.get('/yo', autenticar, ctrl.yo);
router.post('/ser-cliente', autenticar, autorizar('prestador'), ctrl.serCliente);

module.exports = router;
