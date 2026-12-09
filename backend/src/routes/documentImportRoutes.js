const express=require('express');
const multer=require('multer');
const authMiddleware=require('../middleware/authMiddleware');
const {previewDocumentsFromExcel,importDocumentsFromExcel}=require('../controllers/documentImportController');
const router=express.Router();
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:25*1024*1024},fileFilter:(req,file,cb)=>/\.(xlsx|xls|xlsm)$/i.test(file.originalname)?cb(null,true):cb(new Error('Only Excel files (.xlsx, .xls, .xlsm) are allowed.'))});
router.post('/preview-excel',authMiddleware,upload.single('file'),previewDocumentsFromExcel);
router.post('/import-excel',authMiddleware,upload.single('file'),importDocumentsFromExcel);
module.exports=router;
