import { useMutation } from "@tanstack/react-query";
import { useDispatch } from "react-redux";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { login } from "../api/auth.api";
import { pathAfterLogin } from "@/features/savings/lib/returnPath";

import {
  loginSuccess,
  setLoading,
} from "@/store/authSlice";

export const useLogin = () => {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();

  return useMutation({
    mutationFn: login,

    onMutate: () => {
      dispatch(setLoading(true));
    },

    onSuccess: (data) => {
      dispatch(
        loginSuccess({
          user: data.user,
          accessToken: data.accessToken,
        })
      );

      toast.success("Login successful");

      navigate(pathAfterLogin(location.state), {
        replace: true,
      });
    },

    onError: (error) => {
      toast.error(
        error?.response?.data?.message ||
          "Login failed"
      );
    },

    onSettled: () => {
      dispatch(setLoading(false));
    },
  });
};