import * as ExpoCrypto from 'expo-crypto';
import { installMobileE2eeCsprng } from './e2ee-csprng';

installMobileE2eeCsprng(ExpoCrypto);
