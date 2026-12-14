const { Router } = require('express');
const ranking = require('../controllers/reportes.controller');
const negocio = require('../controllers/reportesNegocio');
const { autenticar, autorizar } = require('../middlewares/autenticacion');

const router = Router();

// Todos los reportes son de administración.
router.use(autenticar, autorizar('admin'));

router.get('/ranking-prestadores', ranking.rankingPrestadores);

// Reportes de negocio.
router.get('/cobertura', negocio.cobertura);
router.get('/ingresos', negocio.ingresos);
router.get('/servicios-mas-contratados', negocio.masContratados);
router.get('/prestadores-tarifas', negocio.tarifas);
router.get('/disponibilidad/:servicioId', negocio.porZona);
router.get('/caracterizacion', negocio.caracterizacion);

module.exports = router;
